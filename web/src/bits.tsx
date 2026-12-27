/**
 * SMALL PIECES USED ON SEVERAL SCREENS
 */
import { type ReactNode, useEffect, useRef } from "react";
import type { Diet } from "./api";

/** The mark printed on every food packet in India: green dot veg, amber egg, brown-red triangle non-veg. */
export function FoodMark({ type }: { type: string }) {
  const [color, label] = type === "veg" ? ["#0B7A3B", "Vegetarian"] : type === "egg" ? ["#B7791F", "Contains egg"] : ["#8E2A1B", "Non-vegetarian"];
  return (
    <svg className="mark" viewBox="0 0 16 16" role="img" aria-label={label}>
      <rect x="1" y="1" width="14" height="14" rx="1.5" fill="none" stroke={color} strokeWidth="1.6" />
      {type === "nonveg" ? <path d="M8 4.2 12 11.4H4z" fill={color} /> : <circle cx="8" cy="8" r="3.4" fill={color} />}
    </svg>
  );
}

// A pop-up window with a title and a Close button.
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close(); }, []);
  return (
    <dialog ref={ref} onCancel={onClose} onClick={(e) => { if (e.target === ref.current) onClose(); }} aria-label={title}>
      <div className="dialog-body">
        <header><h2>{title}</h2><button type="button" className="quiet" onClick={onClose}>Close</button></header>
        {children}
      </div>
    </dialog>
  );
}

// The diet buttons and the allergy buttons.
const DIET_LABEL: Record<Diet, string> = { veg: "Vegetarian", jain: "Jain", eggetarian: "Eggetarian", nonveg: "Non-vegetarian" };
export function DietPicker({ value, onChange }: { value: Diet; onChange: (d: Diet) => void }) {
  return (
    <fieldset className="choices"><legend>What do you eat?</legend>
      {(Object.keys(DIET_LABEL) as Diet[]).map((d) => (
        <label key={d} className={value === d ? "on" : ""}><input type="radio" name="diet" checked={value === d} onChange={() => onChange(d)} />{DIET_LABEL[d]}</label>
      ))}
    </fieldset>
  );
}
export function AllergyPicker({ all, value, onChange }: { all: string[]; value: string[]; onChange: (a: string[]) => void }) {
  return (
    <fieldset className="choices"><legend>Allergies. Genie will never add these.</legend>
      {[...new Set([...all, ...value])].map((a) => {
        const on = value.includes(a);
        return <label key={a} className={on ? "on" : ""}><input type="checkbox" checked={on} onChange={() => onChange(on ? value.filter((x) => x !== a) : [...value, a])} />{a.replace("_", " ")}</label>;
      })}
    </fieldset>
  );
}
