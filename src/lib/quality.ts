/** Own-backend data-quality + intelligence helpers (zero external calls). */

export function isIndianMobile(phone: string): boolean {
  const digits = phone.replace(/\D/g, "").replace(/^91/, "").replace(/^0/, "");
  return /^[6-9]\d{9}$/.test(digits);
}

const TYPO_DOMAINS: Record<string, string> = {
  "gmial.com": "gmail.com", "gmal.com": "gmail.com", "gmail.co": "gmail.com",
  "yaho.com": "yahoo.com", "yahoo.co": "yahoo.com",
  "hotmial.com": "hotmail.com", "outlok.com": "outlook.com",
};

export function emailTypoSuggestion(email: string): string | null {
  const domain = email.split("@")[1]?.toLowerCase();
  if (!domain) return null;
  const fixed = TYPO_DOMAINS[domain];
  return fixed ? email.replace(/@.*$/, `@${fixed}`) : null;
}

const DISPOSABLE = ["mailinator.com", "tempmail.com", "10minutemail.com", "guerrillamail.com"];
const JUNK_NAMES = ["test", "asdf", "qwerty", "demo", "xxx", "abc"];

export function looksJunkLead(name: string, email: string | null): boolean {
  if (JUNK_NAMES.includes(name.trim().toLowerCase())) return true;
  const domain = email?.split("@")[1]?.toLowerCase();
  return !!domain && DISPOSABLE.includes(domain);
}

export function completeness(fields: (string | null | undefined)[]): number {
  if (fields.length === 0) return 100;
  const filled = fields.filter((f) => f && String(f).trim()).length;
  return Math.round((filled / fields.length) * 100);
}

export function subjectScore(subject: string): { score: number; tips: string[] } {
  const tips: string[] = [];
  let score = 100;
  if (subject.length < 10) { score -= 25; tips.push("Too short — be specific"); }
  if (subject.length > 60) { score -= 20; tips.push("Over 60 chars — may truncate on mobile"); }
  if (/!{2,}|\$\$\$|FREE|URGENT|WINNER/i.test(subject)) {
    score -= 30; tips.push("Spam-trigger words/caps");
  }
  if (!/\d/.test(subject)) tips.push("A number (offer %, date) lifts opens");
  if (!/[?]/.test(subject)) tips.push("Questions often out-open statements");
  return { score: Math.max(0, score), tips };
}

const SPAM_WORDS = ["free money", "guaranteed", "no risk", "act now",
  "limited time", "click here", "earn cash", "100% free"];

export function spamWordsIn(text: string): string[] {
  const lower = text.toLowerCase();
  return SPAM_WORDS.filter((w) => lower.includes(w));
}

export function sentimentOf(text: string): "positive" | "negative" | "neutral" {
  const lower = text.toLowerCase();
  const pos = ["thank", "great", "happy", "excellent", "love", "perfect", "awesome"];
  const neg = ["angry", "worst", "bad", "terrible", "refund", "complaint",
    "not working", "broken", "delay", "useless", "fraud"];
  const p = pos.filter((w) => lower.includes(w)).length;
  const n = neg.filter((w) => lower.includes(w)).length;
  return n > p ? "negative" : p > n ? "positive" : "neutral";
}

export function upiQrUrl(upiId: string, amountRupees: number, name: string): string {
  const payload = `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(name)}&am=${amountRupees.toFixed(2)}&cu=INR`;
  return `https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(payload)}`;
}
