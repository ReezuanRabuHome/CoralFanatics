import type { Metadata } from "next";
import { Card } from "@/components/ui/card";
import { GuideBlocks } from "@/components/admin/GuideBlocks";
import { isActorAllowed, requirePermission } from "@/modules/auth/session";
import { readGuide } from "@/modules/help/guide";
import type { GuideBlock } from "@/modules/help/markdown";

type Heading = Extract<GuideBlock, { type: "h" }>;

export const metadata: Metadata = { title: "Help" };

/**
 * The training guide (docs/guide/), for every signed-in role: everyone has dashboard.view. The daily tasks are for
 * everyone; the owner tasks only for those who manage settings (the Owner), and are never sent to anyone else.
 */
export default async function HelpPage() {
  const actor = await requirePermission("dashboard.view");
  const owner = await isActorAllowed(actor, "settings.manage");
  const [daily, ownerTasks] = await Promise.all([readGuide("daily"), owner ? readGuide("owner") : Promise.resolve(null)]);
  // The "On this page" links: each file's task headings (## in the markdown, h3 here).
  const sections = [daily, ownerTasks ?? []].flatMap((blocks) => blocks.filter((b): b is Heading => b.type === "h" && b.level === 3));

  return (
    <div className="mx-auto max-w-[880px]">
      <h1 className="font-heading text-[30px] leading-tight font-medium">Help</h1>
      <p className="mt-1 max-w-[70ch] text-fg-2">
        How to do the everyday jobs in the admin, step by step. The words in bold are the words on the screen. If something still looks wrong, ask the Owner
        {owner ? ", or call the developer" : ""}.
      </p>

      <nav aria-label="On this page" className="mt-5">
        <ul className="flex flex-wrap gap-2">
          {sections.map((h) => (
            <li key={h.id}>
              <a
                href={`#${h.id}`}
                className="inline-flex min-h-11 items-center rounded-[6px] border border-field px-3 text-[14px] font-medium text-fg-2 hover:border-glow hover:text-fg"
              >
                {h.children.map((c) => c.text).join("")}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <Card className="mt-6 p-5 sm:p-6" data-guide="daily">
        <GuideBlocks blocks={daily} />
      </Card>
      {ownerTasks && (
        <Card className="mt-6 p-5 sm:p-6" data-guide="owner">
          <GuideBlocks blocks={ownerTasks} />
        </Card>
      )}
    </div>
  );
}
