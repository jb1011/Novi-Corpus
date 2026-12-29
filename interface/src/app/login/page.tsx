import type { Metadata } from "next";
import { HomeShell } from "@/components/home/HomeShell";
import { LoginPage } from "@/components/home/LoginPage";
import "../home.css";
import "./login.css";

export const metadata: Metadata = {
  title: "Sign in · Novi Corpus",
  description: "Sign in with the guardian wallet, then open your agents.",
};

export default function Login() {
  return (
    <HomeShell>
      <LoginPage />
    </HomeShell>
  );
}
