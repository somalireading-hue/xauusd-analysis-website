import type { Metadata } from "next"
import StrategyBlueprint from "@/app/components/StrategyBlueprint"

export const dynamic = "force-static"

export const metadata: Metadata = {
  title: "XAU/USD Strategy Blueprint & Upgrade Ideas | XAU/USD SMC Terminal",
  description:
    "Separate research page combining the site's causal audit findings, Power of 3, Module 2, and 4-venue intensity into a testable XAU/USD Confluence V1 blueprint and prioritized engineering roadmap.",
}

export default function StrategyBlueprintPage() {
  return <StrategyBlueprint />
}
