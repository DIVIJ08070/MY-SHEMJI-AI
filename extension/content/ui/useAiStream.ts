// Small hook that drives one AI streaming request (analyze / summarize) through the SW Port and
// exposes its phase + streamed text + (analyze) suggested verdict for the bubble to render. Cancels
// the Port on unmount (no quota decrement for an aborted call — SPEC §5) and supports retry.

import { useEffect, useRef, useState } from 'preact/hooks';
import type { AiStreamRequest, MsgErrorCode, Verdict } from '@shared/messages';
import { streamAiRequest, type AiStream } from './ai';

export type StreamPhase = 'loading' | 'streaming' | 'done' | 'error';

export interface StreamState {
  phase: StreamPhase;
  text: string;
  verdict: Verdict | null;
  errorCode: MsgErrorCode | null;
  errorMessage: string;
  retry: () => void;
}

/** Run `build()` as an AI stream. `build` is re-invoked on mount + each retry (fresh page context). */
export function useAiStream(build: () => AiStreamRequest): StreamState {
  const [phase, setPhase] = useState<StreamPhase>('loading');
  const [text, setText] = useState('');
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [errorCode, setErrorCode] = useState<MsgErrorCode | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [nonce, setNonce] = useState(0);

  const streamRef = useRef<AiStream | null>(null);
  const buildRef = useRef(build);
  buildRef.current = build;

  useEffect(() => {
    setPhase('loading');
    setText('');
    setVerdict(null);
    setErrorCode(null);
    setErrorMessage('');
    streamRef.current = streamAiRequest(buildRef.current(), {
      onDelta: (t) => {
        setPhase('streaming');
        setText((s) => s + t);
      },
      onDone: (reply, v) => {
        streamRef.current = null;
        setText(reply);
        setVerdict(v);
        setPhase('done');
      },
      onError: (code, message) => {
        streamRef.current = null;
        setErrorCode(code);
        setErrorMessage(message);
        setPhase('error');
      },
    });
    return () => streamRef.current?.cancel();
  }, [nonce]);

  return { phase, text, verdict, errorCode, errorMessage, retry: () => setNonce((n) => n + 1) };
}
