/**
 * THE TWO POP-UPS: "PROFILE" AND "USE IN CLAUDE"
 */
import { type FormEvent, useState } from "react";
import { api, type Meta, type User } from "./api";
import { AllergyPicker, Dialog, DietPicker } from "./bits";

// Change diet, allergies, address and budget.
export function ProfileDialog({ user, meta, onClose, onSaved }: { user: User; meta: Meta; onClose: () => void; onSaved: (u: User) => void }) {
  const [diet, setDiet] = useState(user.diet), [allergens, setAllergens] = useState(user.allergens);
  const [spot, setSpot] = useState<{ lat: number; lng: number } | null>(null), [note, setNote] = useState("");
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      const { user: u } = await api("PUT", "/me/profile", { name: f.get("name"), city: f.get("city"), address: f.get("address"), diet, allergens, budget: Number(f.get("budget")) || null, ...(spot ?? {}) });
      onSaved(u);
    } catch (err) { setNote((err as Error).message); }
  }
  const locate = () => navigator.geolocation.getCurrentPosition(
    (p) => { setSpot({ lat: p.coords.latitude, lng: p.coords.longitude }); setNote("Location found. Delivery times will be measured to this spot after you save."); },
    () => setNote("Your browser did not share a location. Delivery times are measured to the city centre."));
  return (
    <Dialog title="Your profile" onClose={onClose}>
      <form onSubmit={save}>
        <div className="pair">
          <label className="field">Name<input name="name" defaultValue={user.name} /></label>
          <label className="field">City<select name="city" defaultValue={user.city}>{meta.cities.map((c) => <option key={c}>{c}</option>)}</select></label>
        </div>
        <label className="field">Delivery address<input name="address" defaultValue={user.address} /></label>
        {"geolocation" in navigator && <button type="button" className="quiet" onClick={locate}>Use my current location</button>}
        <DietPicker value={diet} onChange={setDiet} />
        <AllergyPicker all={meta.allergens} value={allergens} onChange={setAllergens} />
        <label className="field short">Usual budget per order<input name="budget" type="number" min={1} step={1} inputMode="numeric" defaultValue={user.budget ?? ""} /></label>
        {note && <p className="fine" role="status">{note}</p>}
        <button className="primary">Save profile</button>
      </form>
    </Dialog>
  );
}

// Makes a token and shows the settings to paste into Claude Desktop or Cursor.
export function ConnectDialog({ onClose }: { onClose: () => void }) {
  const [token, setToken] = useState(""), [copied, setCopied] = useState("");
  const url = `${location.origin}/mcp`, t = token || "YOUR_TOKEN";
  const copy = (name: string, text: string) => navigator.clipboard.writeText(text).then(() => setCopied(name), () => {});
  const snippets = [
    { name: "Claude Desktop", hint: "Needs Node on your computer. Settings, Developer, Edit config. Quit Claude fully and open it again after saving.", text: JSON.stringify({ mcpServers: { twiggy: { command: "npx", args: ["-y", "mcp-remote", url, "--header", "Authorization:${AUTH_HEADER}", "--no-oauth"], env: { AUTH_HEADER: `Bearer ${t}` } } } }, null, 2) },
    { name: "Cursor", hint: "Save as .cursor/mcp.json in a project, or in your home folder.", text: JSON.stringify({ mcpServers: { twiggy: { url, headers: { Authorization: `Bearer ${t}` } } } }, null, 2) },
  ];
  return (
    <Dialog title="Order from your own assistant" onClose={onClose}>
      <p>Claude, Cursor or any app that speaks MCP can order for you with the same rules: your diet, your allergies, and nothing without your yes.</p>
      {token ? <><p className="fine">This token is shown once. Anyone who has it can order as you, so keep it private.</p><input className="share" readOnly value={token} aria-label="Your token" onFocus={(e) => e.target.select()} /></>
        : <button type="button" className="primary" onClick={async () => setToken((await api("POST", "/me/mcp-token", {})).token)}>Create my token</button>}
      {token && <button type="button" className="quiet" onClick={async () => { await api("DELETE", "/me/mcp-token"); setToken(""); }}>Revoke this token</button>}
      {snippets.map((s) => (
        <div className="snippet" key={s.name}>
          <h3>{s.name}</h3><p className="fine">{s.hint}</p>
          <pre tabIndex={0}>{s.text}</pre>
          <button type="button" className="quiet" onClick={() => copy(s.name, s.text)}>{copied === s.name ? "Copied" : `Copy for ${s.name}`}</button>
        </div>
      ))}
    </Dialog>
  );
}
