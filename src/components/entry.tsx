"use client";
import { useEffect, useState, type FormEvent } from "react";
import {
  ArrowLeft,
  ChartNoAxesColumn,
  CheckCheck,
  Eye,
  EyeOff,
  FileUp,
  ListFilter,
  LoaderCircle,
} from "lucide-react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Message } from "./common";
import { ACCOUNT_OPTIONS } from "@/lib/account-names";

export function Entry({
  onLogin,
  onDemo,
  configured,
}: {
  onLogin: () => void;
  onDemo: () => void;
  configured: boolean;
}) {
  const [interactive, setInteractive] = useState(false);
  useEffect(() => setInteractive(true), []);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    setError("");
    setPending(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
        cache: "no-store",
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "הכניסה נכשלה. אפשר לנסות שנית.");
      }
      setPassword("");
      onLogin();
    } catch (e) {
      setError(
        e instanceof TypeError
          ? "החיבור לשרת נכשל. נסו שוב."
          : e instanceof Error
            ? e.message
            : "הכניסה נכשלה.",
      );
    } finally {
      setPending(false);
    }
  }
  return (
    <main id="main" className="entry-main">
      <section className="entry-panel">
        <div className="entry-text">
          <div className="entry-heading">
            <i aria-hidden="true" />
            <h1>התאמת תשלומי דיירים</h1>
            <p>
              בדקו מי שילם, עבור אילו חודשים ומה נותר לגבות, באמצעות התאמה בין
              דוח הגבייה לתנועות הבנק.
            </p>
          </div>
          <form
            className="login-form"
            method="post"
            action="/api/auth/login"
            onSubmit={submit}
          >
            <label htmlFor="username">שם משתמש</label>
            <select
              id="username"
              name="username"
              className="login-username"
              autoComplete="username"
              value={username}
              required
              disabled={!interactive || !configured || pending}
              onChange={(event) => {
                setUsername(event.target.value);
                setPassword("");
                setShow(false);
                setError("");
              }}
            >
              <option disabled value="">
                בחרו משתמש
              </option>
              {ACCOUNT_OPTIONS.map(({ username, label }) => (
                <option key={username} value={username}>
                  {label}
                </option>
              ))}
            </select>
            <label htmlFor="password">סיסמת כניסה</label>
            <div className="password-field">
              <Input
                id="password"
                name="password"
                type={show ? "text" : "password"}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                disabled={!interactive || !configured || pending}
                placeholder="הקלידו את הסיסמה לסביבת העבודה"
              />
              <button
                type="button"
                className="eye-btn"
                aria-label={show ? "הסתרת הסיסמה" : "הצגת הסיסמה"}
                aria-pressed={show}
                onClick={() => setShow(!show)}
              >
                {show ? <EyeOff /> : <Eye />}
              </button>
            </div>
            {error && <Message>{error}</Message>}
            {!configured && (
              <Message kind="info">
                כניסה פרטית תתאפשר לאחר הגדרת המשתמשים בשרת. דוח הדוגמה זמין
                כעת.
              </Message>
            )}
            <Button
              className="login-button"
              disabled={!interactive || !configured || pending}
            >
              {pending ? <LoaderCircle className="spin" /> : null}כניסה לסביבת
              העבודה
              <ArrowLeft />
            </Button>
          </form>
          <button type="button" className="demo-link" onClick={onDemo}>
            <span className="demo-icon">
              <ChartNoAxesColumn />
            </span>
            <span>
              <strong>פתיחת דוח לדוגמה</strong>
              <small>התנסות עם נתונים בדויים</small>
            </span>
            <ArrowLeft className="demo-arrow" />
          </button>
        </div>
        <figure className="entry-photo">
          <img
            src="/brand/residence.webp"
            alt=""
            fetchPriority="high"
            width="1120"
            height="1400"
          />
          <figcaption>
            <div>
              <FileUp />
              <span>העלאת מסמכים</span>
            </div>
            <div>
              <ListFilter />
              <span>בדיקת התאמות</span>
            </div>
            <div>
              <CheckCheck />
              <span>הפקת דוח</span>
            </div>
          </figcaption>
        </figure>
      </section>
    </main>
  );
}
