"use client";

import { useState, type FormEvent } from "react";
import { COMPANY_SIZES } from "@/lib/home/demoRequest";

const EMPTY = {
  firstName: "",
  lastName: "",
  email: "",
  jobTitle: "",
  companyName: "",
  companySize: "",
  message: "",
  website: "",
};

export function DemoForm() {
  const [fields, setFields] = useState(EMPTY);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  function set(key: keyof typeof EMPTY, value: string) {
    setFields((current) => ({ ...current, [key]: value }));
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSending(true);
    setError("");
    try {
      const response = await fetch("/api/demo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(fields),
      });
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) {
        setError(body?.error || "We could not send that just now. Please try again in a moment.");
        return;
      }
      setSent(true);
    } catch {
      setError("We could not send that just now. Please try again in a moment.");
    } finally {
      setSending(false);
    }
  }

  if (sent) {
    return (
      <div className="demo-card">
        <h2>Request received.</h2>
        <p className="lead">We will write to you shortly.</p>
      </div>
    );
  }

  return (
    <form className="demo-card demo-form" onSubmit={onSubmit}>
      <div className="demo-grid">
        <Field label="First name" value={fields.firstName} onChange={(value) => set("firstName", value)} autoComplete="given-name" />
        <Field label="Last name" value={fields.lastName} onChange={(value) => set("lastName", value)} autoComplete="family-name" />
      </div>
      <Field label="Work email" value={fields.email} onChange={(value) => set("email", value)} type="email" autoComplete="email" />
      <Field label="Job title" value={fields.jobTitle} onChange={(value) => set("jobTitle", value)} autoComplete="organization-title" />
      <div className="demo-grid">
        <Field label="Company name" value={fields.companyName} onChange={(value) => set("companyName", value)} autoComplete="organization" />
        <label className="field">
          Company size<span aria-hidden="true">*</span>
          <select className="input" required value={fields.companySize} onChange={(event) => set("companySize", event.target.value)}>
            <option value="" disabled>
              Select
            </option>
            {COMPANY_SIZES.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="field">
        Message <span className="optional">Optional</span>
        <textarea className="input" rows={4} maxLength={2000} value={fields.message} onChange={(event) => set("message", event.target.value)} />
      </label>
      <label className="hp" aria-hidden="true">
        Website
        <input tabIndex={-1} autoComplete="off" value={fields.website} onChange={(event) => set("website", event.target.value)} />
      </label>
      <button className="btn primary" type="submit" disabled={sending}>
        {sending ? "Sending" : "Request a demo"}
      </button>
      <p className="demo-note">By sending this, you agree we may contact you about a demo.</p>
      {error ? (
        <p className="demo-error" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}

function Field({
  label,
  value,
  onChange,
  type = "text",
  autoComplete,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  autoComplete?: string;
}) {
  return (
    <label className="field">
      {label}
      <span aria-hidden="true">*</span>
      <input className="input" required type={type} autoComplete={autoComplete} value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}
