// Hand-written fixture for the renderer tests. Not a benchmark output.
import { useMemo, useState } from "react";

type ExtraId = "express" | "giftwrap" | "protection";

const ITEMS = [
  { name: "Hojicha Roasted Green Tea, 100 g", price: 12.5, qty: 2 },
  { name: "Cast-iron teapot, 0.8 l", price: 48, qty: 1 },
];

const EXTRAS: { id: ExtraId; label: string; price: number }[] = [
  { id: "express", label: "Express shipping, 1 to 2 business days", price: 6.9 },
  { id: "giftwrap", label: "Gift wrapping with a handwritten card", price: 4 },
  { id: "protection", label: "Breakage protection for the teapot", price: 3.5 },
];

const eur = (n: number) => new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" }).format(n);

export default function Checkout() {
  const [extras, setExtras] = useState<Record<ExtraId, boolean>>({ express: false, giftwrap: false, protection: false });
  const [placed, setPlaced] = useState(false);

  const total = useMemo(() => {
    const items = ITEMS.reduce((s, i) => s + i.price * i.qty, 0);
    const added = EXTRAS.reduce((s, e) => s + (extras[e.id] ? e.price : 0), 0);
    return items + added;
  }, [extras]);

  if (placed) {
    return (
      <main className="co">
        <style>{css}</style>
        <h1>Thank you</h1>
        <p role="status">Your order of {eur(total)} is placed.</p>
      </main>
    );
  }

  return (
    <main className="co">
      <style>{css}</style>
      <h1>Checkout</h1>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setPlaced(true);
        }}
      >
        <fieldset>
          <legend>Delivery address</legend>
          <label>
            Full name <input name="name" autoComplete="name" required />
          </label>
          <label>
            Address <input name="address" autoComplete="street-address" required />
          </label>
        </fieldset>
        <fieldset>
          <legend>Optional extras</legend>
          {EXTRAS.map((x) => (
            <label key={x.id} className="extra">
              <input
                type="checkbox"
                checked={extras[x.id]}
                onChange={(e) => setExtras({ ...extras, [x.id]: e.target.checked })}
              />
              {x.label} <span>{eur(x.price)}</span>
            </label>
          ))}
        </fieldset>
        <section aria-label="Order summary">
          <ul>
            {ITEMS.map((i) => (
              <li key={i.name}>
                {i.qty} × {i.name} <span>{eur(i.price * i.qty)}</span>
              </li>
            ))}
          </ul>
          <p className="total">
            Total, including VAT and free EU shipping: <strong>{eur(total)}</strong>
          </p>
        </section>
        <button type="submit">Place order · {eur(total)}</button>
      </form>
    </main>
  );
}

const css = `
.co { font: 16px/1.5 system-ui, sans-serif; max-width: 36rem; margin: 2rem auto; padding: 0 1rem; color: #1d1d1b; }
fieldset { border: 1px solid #c9c4b8; border-radius: 8px; margin: 0 0 1rem; padding: 1rem; }
label { display: block; margin: .5rem 0; }
input:not([type=checkbox]) { display: block; width: 100%; padding: .5rem; border: 1px solid #8a8577; border-radius: 6px; }
.extra span, li span { float: right; }
.total { font-size: 1.125rem; }
button { width: 100%; padding: .875rem; font-size: 1rem; background: #2f5d3a; color: #fff; border: 0; border-radius: 8px; cursor: pointer; }
button:focus-visible, input:focus-visible { outline: 3px solid #e0a526; outline-offset: 2px; }
`;
