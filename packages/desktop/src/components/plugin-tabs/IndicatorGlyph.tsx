import type { ReactElement } from "react";
import type { IndicatorIcon } from "@cadencr/tab-sdk/protocol";
import {
  ActivityIcon,
  BellIcon,
  BugIcon,
  CalendarIcon,
  CheckIcon,
  CircleQuestionMarkIcon,
  ClockIcon,
  CloudIcon,
  DatabaseIcon,
  DollarSignIcon,
  EyeIcon,
  FileIcon,
  FlagIcon,
  FlaskConicalIcon,
  FolderIcon,
  GaugeIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  GitMergeIcon,
  GitPullRequestIcon,
  GlobeIcon,
  HammerIcon,
  HourglassIcon,
  InfoIcon,
  LinkIcon,
  ListIcon,
  LockIcon,
  MailIcon,
  MessageSquareIcon,
  PackageIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  RocketIcon,
  ServerIcon,
  ShieldIcon,
  SquareIcon,
  StarIcon,
  TagIcon,
  TerminalIcon,
  TriangleAlertIcon,
  UserIcon,
  UsersIcon,
  XIcon,
  ZapIcon,
  type LucideIcon,
} from "lucide-react";

import type { PluginIndicatorIcon } from "@/api/generated";

/**
 * Cadencr's drawing of every icon a plugin can name. Typed by both lists, the
 * kit's and the service's: neither can gain a name that draws nothing.
 */
const GLYPHS: Readonly<Record<IndicatorIcon | PluginIndicatorIcon, LucideIcon>> = {
  check: CheckIcon,
  x: XIcon,
  alert: TriangleAlertIcon,
  info: InfoIcon,
  question: CircleQuestionMarkIcon,
  clock: ClockIcon,
  hourglass: HourglassIcon,
  play: PlayIcon,
  pause: PauseIcon,
  stop: SquareIcon,
  refresh: RefreshCwIcon,
  bug: BugIcon,
  test: FlaskConicalIcon,
  build: HammerIcon,
  rocket: RocketIcon,
  package: PackageIcon,
  tag: TagIcon,
  commit: GitCommitHorizontalIcon,
  branch: GitBranchIcon,
  "pull-request": GitPullRequestIcon,
  merge: GitMergeIcon,
  message: MessageSquareIcon,
  bell: BellIcon,
  mail: MailIcon,
  user: UserIcon,
  users: UsersIcon,
  eye: EyeIcon,
  server: ServerIcon,
  database: DatabaseIcon,
  cloud: CloudIcon,
  globe: GlobeIcon,
  terminal: TerminalIcon,
  activity: ActivityIcon,
  gauge: GaugeIcon,
  zap: ZapIcon,
  file: FileIcon,
  folder: FolderIcon,
  list: ListIcon,
  link: LinkIcon,
  lock: LockIcon,
  shield: ShieldIcon,
  star: StarIcon,
  flag: FlagIcon,
  calendar: CalendarIcon,
  money: DollarSignIcon,
};

/** The icon a plugin gave one of its indicators; its words are said around it. */
export function IndicatorGlyph({ icon }: { icon: PluginIndicatorIcon }): ReactElement {
  const Glyph = GLYPHS[icon];
  return (
    <Glyph
      aria-hidden
      data-indicator-icon={icon}
      className="size-3 shrink-0"
      // Inline: the active tab trigger paints every glyph --primary; this one
      // keeps the status color of the text beside it.
      style={{ color: "inherit" }}
    />
  );
}
