import { spawn as spawnChild } from "node:child_process";
import { randomUUID } from "node:crypto";

export const MAX_CODE_BYTES = 32 * 1024;
export const MAX_CODE_FILES = 10;
export const MAX_CODE_TOTAL_BYTES = 64 * 1024;
export const CODE_TIMEOUT_MS = 5_000;
export const MAX_CODE_OUTPUT_BYTES = 48 * 1024;

const PYTHON_SANDBOX_BOOTSTRAP = `import json, os, sys, traceback
root = "/tmp/work"
os.makedirs(root, exist_ok=True)
payload = json.loads(sys.stdin.read())
for item in payload["files"]:
    name = item["name"]
    if os.path.basename(name) != name or not name.endswith(".py"):
        raise ValueError("Invalid Python filename")
    with open(os.path.join(root, name), "w", encoding="utf-8") as target:
        target.write(item["content"])
os.chdir(root)
sys.path.insert(0, root)
main = payload["mainFile"]
sys.argv = [main]
try:
    source = open(os.path.join(root, main), encoding="utf-8").read()
    exec(compile(source, main, "exec"), {"__name__": "__main__", "__file__": main})
except SystemExit as error:
    if error.code not in (None, 0):
        print(error, file=sys.stderr)
        raise
except BaseException:
    traceback.print_exc()
    raise SystemExit(1)
`;

export function validatePythonFiles({ code, files, mainFile }) {
  const candidates = Array.isArray(files) && files.length ? files : [{ name: "main.py", content: code }];
  if (candidates.length > MAX_CODE_FILES) throw Object.assign(new Error(`Use no more than ${MAX_CODE_FILES} Python files per run.`), { status: 413 });
  const normalized = [];
  const names = new Set();
  let totalBytes = 0;
  for (const file of candidates) {
    const name = typeof file?.name === "string" ? file.name.trim() : "";
    const content = typeof file?.content === "string" ? file.content : "";
    if (!/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}\.py$/.test(name) || name === "..py") {
      throw Object.assign(new Error("Python filenames can contain letters, numbers, dots, dashes, and underscores only."), { status: 400 });
    }
    if (names.has(name)) throw Object.assign(new Error(`The Python file ${name} appears more than once.`), { status: 400 });
    names.add(name);
    const bytes = Buffer.byteLength(content, "utf8");
    if (bytes > MAX_CODE_BYTES) throw Object.assign(new Error(`Each Python file can contain up to ${MAX_CODE_BYTES / 1024} KB.`), { status: 413 });
    totalBytes += bytes;
    normalized.push({ name, content });
  }
  if (!totalBytes) throw Object.assign(new Error("Add Python code before running it."), { status: 400 });
  if (totalBytes > MAX_CODE_TOTAL_BYTES) throw Object.assign(new Error(`Combined Python files can contain up to ${MAX_CODE_TOTAL_BYTES / 1024} KB.`), { status: 413 });
  const selected = typeof mainFile === "string" && mainFile ? mainFile : normalized[0]?.name;
  if (!names.has(selected)) throw Object.assign(new Error("Choose a main Python file that is included in the request."), { status: 400 });
  return { files: normalized, mainFile: selected };
}

function killContainer(dockerPath, name, spawnImpl) {
  for (const args of [["kill", name], ["rm", "--force", name]]) {
    try {
      const cleanup = spawnImpl(dockerPath, args, { stdio: "ignore", windowsHide: true });
      cleanup.unref?.();
    } catch { /* best-effort container cleanup after a timeout */ }
  }
}

export function createPythonSandboxRunner({
  spawnImpl = spawnChild,
  dockerPath = process.env.DOCKER_BIN || "docker",
  image = process.env.PYTHON_SANDBOX_IMAGE || "nexora-python-sandbox:latest",
  timeoutMs = CODE_TIMEOUT_MS,
  maxOutputBytes = MAX_CODE_OUTPUT_BYTES,
} = {}) {
  return async function runPython(sourceFiles) {
    const validated = validatePythonFiles(sourceFiles);
    const name = `nexora-run-${randomUUID()}`;
    const args = [
      "run", "--rm", "--interactive", "--name", name,
      "--pull=never", "--network=none", "--read-only", "--cap-drop=ALL",
      "--security-opt=no-new-privileges:true", "--pids-limit=32", "--cpus=0.5",
      "--memory=128m", "--memory-swap=128m", "--user=65534:65534",
      "--workdir=/tmp", "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=16m",
      image, "python", "-I", "-S", "-B", "-c", PYTHON_SANDBOX_BOOTSTRAP,
    ];

    return await new Promise((resolve, reject) => {
      let child;
      try {
        child = spawnImpl(dockerPath, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
      } catch (error) {
        reject(Object.assign(new Error("Python sandbox is unavailable. Install Docker Desktop with the Linux container engine and build backend/sandbox/python.Dockerfile."), { status: 503, cause: error }));
        return;
      }
      let stdout = "";
      let stderr = "";
      let outputBytes = 0;
      let timedOut = false;
      let outputLimited = false;
      let settled = false;
      let timer;
      const append = (target, chunk, setter) => {
        const value = Buffer.from(chunk);
        const remaining = Math.max(0, maxOutputBytes - outputBytes);
        const kept = value.subarray(0, remaining);
        setter((target + kept.toString("utf8")).slice(-maxOutputBytes));
        outputBytes += value.length;
        if (value.length > remaining) {
          outputLimited = true;
          child.kill("SIGTERM");
          setTimeout(() => killContainer(dockerPath, name, spawnImpl), 150).unref?.();
        }
      };
      child.stdout?.on("data", (chunk) => append(stdout, chunk, (value) => { stdout = value; }));
      child.stderr?.on("data", (chunk) => append(stderr, chunk, (value) => { stderr = value; }));
      child.once("error", (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error.code === "ENOENT") reject(Object.assign(new Error("Python sandbox is unavailable because Docker is not installed. Install Docker Desktop with the Linux container engine and build backend/sandbox/python.Dockerfile."), { status: 503, cause: error }));
        else reject(Object.assign(new Error("Python sandbox could not start. Check that Docker is running and accessible to the backend."), { status: 503, cause: error }));
      });
      timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
        setTimeout(() => killContainer(dockerPath, name, spawnImpl), 150).unref?.();
      }, timeoutMs);
      child.once("close", (exitCode) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const infrastructureIssue = /cannot connect|is the docker daemon running|error during connect|unable to find image|no such image|pull access denied/i.test(stderr);
        const status = timedOut ? "timeout" : outputLimited ? "output_limit" : exitCode === 0 ? "completed" : infrastructureIssue ? "unavailable" : "error";
        const error = infrastructureIssue
          ? /image|pull access denied/i.test(stderr)
            ? "The Python sandbox image is missing. From the project root, build it with: docker build -t nexora-python-sandbox:latest -f backend/sandbox/python.Dockerfile backend/sandbox"
            : "Docker is installed but its Linux container engine is unavailable. Start Docker Desktop and retry."
          : undefined;
        resolve({ stdout, stderr, exitCode: exitCode ?? 1, status, timedOut, outputLimited, ...(error ? { error } : {}) });
      });
      child.stdin?.end(JSON.stringify({ ...validated, files: validated.files }));
    });
  };
}

export async function runPythonInDocker(sourceFiles) {
  return createPythonSandboxRunner()(sourceFiles);
}
