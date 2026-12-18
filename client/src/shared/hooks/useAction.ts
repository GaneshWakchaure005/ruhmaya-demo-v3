import { useState } from 'react';
import { message } from '../lib/format.js';

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  async function execute<T>(task: () => Promise<T>, success?: string) {
    setBusy(true); setError(undefined); setNotice(undefined);
    try { const value = await task(); setNotice(success); return value; }
    catch (error) { setError(message(error)); return undefined; }
    finally { setBusy(false); }
  }
  return { busy, error, notice, execute };
}
