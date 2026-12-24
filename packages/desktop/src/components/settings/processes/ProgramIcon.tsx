import { memo, type FC, type ReactElement, type SVGProps } from "react";
import {
  Bun,
  Deno,
  Docker,
  Git,
  Go,
  Gradle,
  Java,
  Node,
  NPM,
  Perl,
  PHP,
  PNPM,
  Python,
  Ruby,
  Rust,
  Shell,
  Swift,
  TypeScript,
  Yarn,
} from "@react-symbols/icons/files";
import { Cog } from "lucide-react";
import type { ProcessResources } from "@/api/generated";
import { CadencrLogo } from "@/components/CadencrLogo";
import { ProviderIcon } from "@/lib/provider-icons";

/** By program, without the version some carry in their name (`python3.12`). */
const PROGRAM_ICONS = new Map<string, FC<SVGProps<SVGSVGElement>>>([
  ["bun", Bun],
  ["cargo", Rust],
  ["clippy-driver", Rust],
  ["deno", Deno],
  ["docker", Docker],
  ["git", Git],
  ["go", Go],
  ["gradle", Gradle],
  ["java", Java],
  ["node", Node],
  ["npm", NPM],
  ["npx", NPM],
  ["perl", Perl],
  ["php", PHP],
  ["pnpm", PNPM],
  ["python", Python],
  ["ruby", Ruby],
  ["rust-analyzer", Rust],
  ["rustc", Rust],
  ["swift", Swift],
  ["tsc", TypeScript],
  ["tsserver", TypeScript],
  ["uv", Python],
  ["uvx", Python],
  ["yarn", Yarn],
  ...["bash", "dash", "fish", "sh", "zsh"].map((shell) => [shell, Shell] as const),
]);

const OWN_PROGRAM = "cadencr-service";

/** What a process runs, next to its name: the agent's logo, else the program's. */
export const ProgramIcon = memo(function ProgramIcon({
  name,
  source,
  runtimeProvider,
}: Pick<ProcessResources, "name" | "source"> & {
  runtimeProvider: string | null | undefined;
}): ReactElement {
  const program = (name.split(" ")[0] ?? name).toLowerCase();
  const Icon = PROGRAM_ICONS.get(program.replace(/[\d.]+$/, ""));
  return (
    <span aria-hidden className="grid size-4 shrink-0 place-items-center">
      {source === "agent" && runtimeProvider ? (
        <ProviderIcon providerId={runtimeProvider} alt="" className="size-3.5" />
      ) : program === OWN_PROGRAM ? (
        <CadencrLogo className="size-3.5" />
      ) : Icon ? (
        <Icon width={16} height={16} />
      ) : (
        <Cog className="size-3.5 text-muted-foreground" />
      )}
    </span>
  );
});
