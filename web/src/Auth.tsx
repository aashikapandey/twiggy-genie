/**
 * SIGN UP, LOG IN, OR TRY AS A GUEST
 */
import { type FormEvent, useState } from "react";
import { api, type Diet, type Meta, type User } from "./api";
import { AllergyPicker, DietPicker, FoodMark } from "./bits";

export function Auth({ meta, notice, onIn }: { meta: Meta; notice: string; onIn: (u: User) => void }) {
  const [mode, setMode] = useState<"signup" | "login">(notice ? "login" : "signup");
  const [diet, setDiet] = useState<Diet>("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // Reads the form and calls the right address. The server checks everything again.
  async function go(e: FormEvent<HTMLFormElement> | null, guest = false) {
    e?.preventDefault();
    const form = new FormData(e?.currentTarget ?? (document.getElementById("auth-form") as HTMLFormElement));
    const text = (k: string) => String(form.get(k) ?? "").trim();
    const profile = { name: text("name") || undefined, city: text("city") || undefined, address: text("address") || undefined, diet, allergens, budget: Number(text("budget")) || null };
    setBusy(true); setError("");
    try {
      const r = guest ? await api("POST", "/auth/guest", { profile })
        : mode === "signup" ? await api("POST", "/auth/signup", { email: text("email"), password: form.get("password"), profile })
        : await api("POST", "/auth/login", { email: text("email"), password: form.get("password") });
      onIn(r.user);
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }

  return (
    <main className="welcome">
      <section className="pitch">
        <p className="wordmark light">Twiggy Genie</p>
        <h1>“Something spicy under ₹300, here in 30 minutes, no peanuts.”</h1>
        <p className="after">Say it like that. Genie finds the dish, prints the bill, and orders only after your yes.</p>
        <div className="slip sample" aria-hidden="true">
          <h3>Sweet Corner 85</h3>
          <ul className="lines"><li><FoodMark type="veg" /><span className="what">1 × Mysore Masala Dosa</span><span className="price">₹272</span></li></ul>
          <p className="total"><span>Total</span><span>₹272</span></p>
          <p className="fine">20 minutes to you. No peanuts.</p>
        </div>
      </section>
      <section className="entry">
        <form id="auth-form" onSubmit={(e) => go(e)}>
          <h2>{mode === "signup" ? "Create your account" : "Log in"}</h2>
          {notice && <p className="fine" role="status">{notice}</p>}
          <div className="alt">
            <button type="button" className="quiet" onClick={() => { setMode(mode === "signup" ? "login" : "signup"); setError(""); }}>{mode === "signup" ? "I already have an account" : "Create an account instead"}</button>
            {mode === "signup" && <button type="button" className="quiet" disabled={busy} onClick={() => go(null, true)}>Try it without an account</button>}
          </div>
          <div className="pair">
          <label className="field">Email<input name="email" type="email" autoComplete="email" required /></label>
          <label className="field">Password<input name="password" type="password" minLength={mode === "signup" ? 8 : 1} autoComplete={mode === "signup" ? "new-password" : "current-password"} required />{mode === "signup" && <small>At least 8 characters</small>}</label>
          </div>
          {mode === "signup" && <>
            <div className="pair">
              <label className="field">Name<input name="name" autoComplete="given-name" /></label>
              <label className="field">City<select name="city">{meta.cities.map((c) => <option key={c}>{c}</option>)}</select></label>
            </div>
            <label className="field">Delivery address<input name="address" autoComplete="street-address" placeholder="Flat, street, area" /></label>
            <DietPicker value={diet} onChange={setDiet} />
            <AllergyPicker all={meta.allergens} value={allergens} onChange={setAllergens} />
            <label className="field short">Usual budget per order<input name="budget" type="number" min={1} step={1} inputMode="numeric" placeholder="₹500" /></label>
          </>}
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary" disabled={busy}>{mode === "signup" ? "Create account" : "Log in"}</button>
        </form>
      </section>
    </main>
  );
}
