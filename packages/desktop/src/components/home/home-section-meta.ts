import {
  ActivityIcon,
  BoxesIcon,
  CalendarClockIcon,
  CpuIcon,
  FileDiffIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  ListTodoIcon,
  MessageSquareTextIcon,
  PuzzleIcon,
  RadioTowerIcon,
  type LucideIcon,
} from "lucide-react";
import { AgentIcon } from "@/components/AgentIcon";
import type { HomeSectionId } from "@/lib/home/home-sections";
import { translateUi } from "@/lib/i18n/ui";

export interface HomeSectionMeta {
  label: string;
  Icon: LucideIcon;
  /** The icon's color: what tells the sections apart at a glance. */
  tone: string;
}

export const HOME_SECTION_META: Record<HomeSectionId, HomeSectionMeta> = {
  status: {
    get label() {
      return translateUi("workspace.home.section.status", "Status");
    },
    Icon: ActivityIcon,
    tone: "text-(--row-tone-working)",
  },
  changes: {
    get label() {
      return translateUi("workspace.home.section.changes", "Changes");
    },
    Icon: FileDiffIcon,
    tone: "text-[var(--acc-orange)]",
  },
  "pull-requests": {
    get label() {
      return translateUi("workspace.home.section.pullRequests", "Pull requests");
    },
    Icon: GitPullRequestIcon,
    tone: "text-[var(--acc-cyan)]",
  },
  tasks: {
    get label() {
      return translateUi("workspace.home.section.tasks", "Tasks");
    },
    Icon: ListTodoIcon,
    tone: "text-[var(--acc-yellow)]",
  },
  agents: {
    get label() {
      return translateUi("workspace.home.section.agents", "Sub-agents");
    },
    Icon: AgentIcon,
    tone: "text-(--row-tone-working)",
  },
  objects: {
    get label() {
      return translateUi("workspace.home.section.objects", "Objects");
    },
    Icon: BoxesIcon,
    tone: "text-[var(--acc-pink)]",
  },
  branches: {
    get label() {
      return translateUi("workspace.home.section.branches", "Branches");
    },
    Icon: GitBranchIcon,
    tone: "text-[var(--acc-purple)]",
  },
  resources: {
    get label() {
      return translateUi("workspace.home.section.resources", "CPU and memory");
    },
    Icon: CpuIcon,
    tone: "text-[var(--acc-cyan)]",
  },
  ports: {
    get label() {
      return translateUi("workspace.home.section.ports", "Ports");
    },
    Icon: RadioTowerIcon,
    tone: "text-[var(--acc-green)]",
  },
  plugins: {
    get label() {
      return translateUi("workspace.home.section.plugins", "Plugins");
    },
    Icon: PuzzleIcon,
    tone: "text-[var(--acc-orange)]",
  },
  schedules: {
    get label() {
      return translateUi("workspace.home.section.schedules", "Schedules");
    },
    Icon: CalendarClockIcon,
    tone: "text-[var(--acc-cyan)]",
  },
  messages: {
    get label() {
      return translateUi("workspace.home.section.messages", "Last messages");
    },
    Icon: MessageSquareTextIcon,
    tone: "text-muted-foreground",
  },
};
