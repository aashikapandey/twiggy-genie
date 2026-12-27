/**
 * VOICE
 * Uses the speech features built into the browser. Works best in Chrome.
 */
import { useCallback, useEffect, useRef, useState } from "react";

const Recognition: any = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
// Can this browser hear and speak? If not, the buttons are hidden.
export const canListen = Boolean(Recognition);
export const canSpeak = "speechSynthesis" in window;

/** Speech in: the browser's own recogniser, tuned to Indian English, which also catches Hinglish. */
export function useListening(onText: (text: string, final: boolean) => void) {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState("");
  const rec = useRef<any>(null);
  const handler = useRef(onText);
  handler.current = onText;
  const stop = useCallback(() => rec.current?.stop(), []);
  const start = useCallback(() => {
    if (!Recognition) return;
    window.speechSynthesis?.cancel();
    setError("");
    const r = new Recognition();
    r.lang = "en-IN"; r.interimResults = true; r.maxAlternatives = 1;
    r.onresult = (e: any) => { const last = e.results[e.results.length - 1]; handler.current([...e.results].map((x: any) => x[0].transcript).join(" ").trim(), last.isFinal); };
    r.onerror = (e: any) => setError(e.error === "not-allowed" ? "Your browser blocked the microphone. Allow it in the address bar, then try again." : e.error === "no-speech" ? "I didn't hear anything. Tap the mic and speak." : "");
    r.onend = () => setListening(false);
    rec.current = r; r.start(); setListening(true);
  }, []);
  useEffect(() => () => rec.current?.abort(), []);
  return { listening, start, stop, error };
}

/** Speech out: reads Genie's reply in an Indian voice when the device has one. */
export function speak(text: string): void {
  if (!canSpeak || !text) return;
  const u = new SpeechSynthesisUtterance(text.replace(/₹\s?([\d,]+)/g, "$1 rupees").replace(/×/g, " ").replace(/\((\w+)\)/g, "$1"));
  const voices = window.speechSynthesis.getVoices();
  u.voice = voices.find((v) => v.lang === "en-IN") ?? voices.find((v) => v.lang.startsWith("en")) ?? null;
  u.lang = "en-IN"; u.rate = 1.03;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(u);
}
