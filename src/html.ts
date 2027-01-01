// Pages are made with html`...`. Everything put into it is made safe, unless it is html itself.
export class Html { readonly text: string; constructor(text: string) { this.text = text; } toString() { return this.text; } }
const safe = (v: unknown): string =>
  v === null || v === undefined || v === false || v === true ? '' : v instanceof Html ? v.text : Array.isArray(v) ? v.map(safe).join('')
    : String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const html = (strings: TemplateStringsArray, ...values: unknown[]) =>
  new Html(strings.reduce((out, s, i) => out + s + (i < values.length ? safe(values[i]) : ''), ''));
