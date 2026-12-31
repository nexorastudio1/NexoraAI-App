import { useState, type FormEvent } from "react";
import { verifyPasscode } from "../utils/passcode";

interface Props {
  hash: string;
  onUnlock: () => void;
}

export function LockScreen({ hash, onUnlock }: Props) {
  const [value, setValue] = useState("");
  const [error, setError] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await verifyPasscode(value, hash);
    if (ok) {
      onUnlock();
    } else {
      setError(true);
      setValue("");
    }
  };

  return (
    <div className="flex h-screen w-full items-center justify-center bg-base-900 px-6">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-xs bg-surface rounded-2xl border border-white/5 p-6 text-center shadow-card"
      >
        <img src="/logo-mark.png" alt="Nexora" className="w-14 h-14 mx-auto object-contain mb-4" />
        <h1 className="font-display font-semibold text-base-50 mb-1">Nexora AI is locked</h1>
        <p className="text-xs text-base-50/40 mb-4">Enter your local passcode to continue.</p>

        <input
          autoFocus
          type="password"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(false);
          }}
          placeholder="Passcode"
          className="w-full bg-surface-light rounded-lg px-3 py-2 text-sm text-base-50 text-center outline-none border border-transparent focus:border-ember/40 mb-2"
        />
        {error && <p className="text-xs text-red-400 mb-2">That passcode isn't right.</p>}

        <button
          type="submit"
          className="w-full px-4 py-2 rounded-lg bg-ember text-onaccent text-sm font-medium hover:brightness-110 transition-all"
        >
          Unlock
        </button>
      </form>
    </div>
  );
}
