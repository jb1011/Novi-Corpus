import { Hero } from "@/components/home/Hero";
import { HomeSections } from "@/components/home/HomeSections";
import { HomeShell } from "@/components/home/HomeShell";
import "./home.css";

export default function Home() {
  return (
    <HomeShell>
      <Hero />
      <HomeSections />
    </HomeShell>
  );
}
