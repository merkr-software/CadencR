import type { VisualIconName, VisualIconTable } from "./visual-icons";
import { iconTableFromModules } from "./visual-icons";

import * as gitBranch from "lucide-react/icons/git-branch";
import * as gitCommitHorizontal from "lucide-react/icons/git-commit-horizontal";
import * as gitMerge from "lucide-react/icons/git-merge";
import * as gitPullRequest from "lucide-react/icons/git-pull-request";
import * as gitCompare from "lucide-react/icons/git-compare";
import * as gitFork from "lucide-react/icons/git-fork";
import * as tag from "lucide-react/icons/tag";
import * as code from "lucide-react/icons/code";
import * as braces from "lucide-react/icons/braces";
import * as terminal from "lucide-react/icons/terminal";
import * as bug from "lucide-react/icons/bug";
import * as testTube from "lucide-react/icons/test-tube";
import * as flaskConical from "lucide-react/icons/flask-conical";
import * as packageIcon from "lucide-react/icons/package";
import * as puzzle from "lucide-react/icons/puzzle";
import * as blocks from "lucide-react/icons/blocks";
import * as file from "lucide-react/icons/file";
import * as fileText from "lucide-react/icons/file-text";
import * as fileCode from "lucide-react/icons/file-code";
import * as filePlus from "lucide-react/icons/file-plus";
import * as fileMinus from "lucide-react/icons/file-minus";
import * as fileDiff from "lucide-react/icons/file-diff";
import * as fileCheck from "lucide-react/icons/file-check";
import * as files from "lucide-react/icons/files";
import * as folder from "lucide-react/icons/folder";
import * as folderOpen from "lucide-react/icons/folder-open";
import * as folderTree from "lucide-react/icons/folder-tree";
import * as check from "lucide-react/icons/check";
import * as checkCheck from "lucide-react/icons/check-check";
import * as circleCheck from "lucide-react/icons/circle-check";
import * as circleX from "lucide-react/icons/circle-x";
import * as circleAlert from "lucide-react/icons/circle-exclamation-point";
import * as circleDot from "lucide-react/icons/circle-dot";
import * as circleDashed from "lucide-react/icons/circle-dashed";
import * as circle from "lucide-react/icons/circle";
import * as x from "lucide-react/icons/x";
import * as triangleAlert from "lucide-react/icons/triangle-exclamation-point";
import * as info from "lucide-react/icons/info";
import * as ban from "lucide-react/icons/ban";
import * as loaderCircle from "lucide-react/icons/loader-circle";
import * as flag from "lucide-react/icons/flag";
import * as bell from "lucide-react/icons/bell";
import * as flame from "lucide-react/icons/flame";
import * as zap from "lucide-react/icons/zap";
import * as shield from "lucide-react/icons/shield";
import * as shieldCheck from "lucide-react/icons/shield-check";
import * as clock from "lucide-react/icons/clock";
import * as hourglass from "lucide-react/icons/hourglass";
import * as timer from "lucide-react/icons/timer";
import * as history from "lucide-react/icons/rotate-ccw-clock";
import * as calendar from "lucide-react/icons/calendar";
import * as milestone from "lucide-react/icons/milestone";
import * as user from "lucide-react/icons/user";
import * as users from "lucide-react/icons/users";
import * as bot from "lucide-react/icons/bot";
import * as arrowRight from "lucide-react/icons/arrow-right";
import * as arrowLeft from "lucide-react/icons/arrow-left";
import * as arrowUp from "lucide-react/icons/arrow-up";
import * as arrowDown from "lucide-react/icons/arrow-down";
import * as arrowUpRight from "lucide-react/icons/arrow-up-right";
import * as arrowDownRight from "lucide-react/icons/arrow-down-right";
import * as arrowRightLeft from "lucide-react/icons/arrow-right-left";
import * as chevronRight from "lucide-react/icons/chevron-right";
import * as chevronDown from "lucide-react/icons/chevron-down";
import * as trendingUp from "lucide-react/icons/trending-up";
import * as trendingDown from "lucide-react/icons/trending-down";
import * as repeat from "lucide-react/icons/repeat";
import * as refreshCw from "lucide-react/icons/refresh-cw";
import * as rotateCcw from "lucide-react/icons/rotate-ccw";
import * as split from "lucide-react/icons/split";
import * as merge from "lucide-react/icons/merge";
import * as workflow from "lucide-react/icons/workflow";
import * as route from "lucide-react/icons/route";
import * as server from "lucide-react/icons/server";
import * as database from "lucide-react/icons/database";
import * as cloud from "lucide-react/icons/cloud";
import * as cpu from "lucide-react/icons/cpu";
import * as hardDrive from "lucide-react/icons/hard-drive";
import * as memoryStick from "lucide-react/icons/memory-stick";
import * as network from "lucide-react/icons/network";
import * as globe from "lucide-react/icons/globe";
import * as lock from "lucide-react/icons/lock";
import * as lockOpen from "lucide-react/icons/lock-open";
import * as keyRound from "lucide-react/icons/key-round";
import * as container from "lucide-react/icons/container";
import * as box from "lucide-react/icons/box";
import * as layers from "lucide-react/icons/layers";
import * as plug from "lucide-react/icons/plug";
import * as webhook from "lucide-react/icons/webhook";
import * as monitor from "lucide-react/icons/monitor";
import * as smartphone from "lucide-react/icons/smartphone";
import * as chartColumn from "lucide-react/icons/chart-column";
import * as chartLine from "lucide-react/icons/chart-line";
import * as chartPie from "lucide-react/icons/chart-pie";
import * as activity from "lucide-react/icons/activity";
import * as gauge from "lucide-react/icons/gauge";
import * as percent from "lucide-react/icons/percent";
import * as target from "lucide-react/icons/target";
import * as trophy from "lucide-react/icons/trophy";
import * as dollarSign from "lucide-react/icons/dollar-sign";
import * as search from "lucide-react/icons/search";
import * as filter from "lucide-react/icons/funnel";
import * as settings from "lucide-react/icons/settings";
import * as slidersHorizontal from "lucide-react/icons/sliders-horizontal";
import * as wrench from "lucide-react/icons/wrench";
import * as hammer from "lucide-react/icons/hammer";
import * as rocket from "lucide-react/icons/rocket";
import * as sparkles from "lucide-react/icons/sparkles";
import * as lightbulb from "lucide-react/icons/lightbulb";
import * as eye from "lucide-react/icons/eye";
import * as link from "lucide-react/icons/link";
import * as externalLink from "lucide-react/icons/external-link";
import * as list from "lucide-react/icons/list";
import * as listChecks from "lucide-react/icons/list-checks";
import * as listTodo from "lucide-react/icons/list-todo";
import * as kanban from "lucide-react/icons/kanban";
import * as layoutDashboard from "lucide-react/icons/layout-dashboard";
import * as messageSquare from "lucide-react/icons/message-square";
import * as bookOpen from "lucide-react/icons/book-open";
import * as star from "lucide-react/icons/star";
import * as trash2 from "lucide-react/icons/trash";
import * as pencil from "lucide-react/icons/pencil";
import * as plus from "lucide-react/icons/plus";
import * as minus from "lucide-react/icons/minus";
import * as copy from "lucide-react/icons/copy";
import * as download from "lucide-react/icons/download";
import * as upload from "lucide-react/icons/upload";
import * as play from "lucide-react/icons/play";
import * as pause from "lucide-react/icons/pause";

/**
 * The shapes behind `VISUAL_ICON_NAMES`, read from the Lucide icon modules the
 * app already depends on. Loaded on demand by `loadVisualAssets`, never with
 * the app. A Lucide alias module re-exports only its component, so a name
 * Lucide renamed imports the icon's current module (`triangle-alert` from
 * `triangle-exclamation-point`).
 */
const MODULES: Record<VisualIconName, unknown> = {
  "git-branch": gitBranch,
  "git-commit-horizontal": gitCommitHorizontal,
  "git-merge": gitMerge,
  "git-pull-request": gitPullRequest,
  "git-compare": gitCompare,
  "git-fork": gitFork,
  tag,
  code,
  braces,
  terminal,
  bug,
  "test-tube": testTube,
  "flask-conical": flaskConical,
  package: packageIcon,
  puzzle,
  blocks,
  file,
  "file-text": fileText,
  "file-code": fileCode,
  "file-plus": filePlus,
  "file-minus": fileMinus,
  "file-diff": fileDiff,
  "file-check": fileCheck,
  files,
  folder,
  "folder-open": folderOpen,
  "folder-tree": folderTree,
  check,
  "check-check": checkCheck,
  "circle-check": circleCheck,
  "circle-x": circleX,
  "circle-alert": circleAlert,
  "circle-dot": circleDot,
  "circle-dashed": circleDashed,
  circle,
  x,
  "triangle-alert": triangleAlert,
  info,
  ban,
  "loader-circle": loaderCircle,
  flag,
  bell,
  flame,
  zap,
  shield,
  "shield-check": shieldCheck,
  clock,
  hourglass,
  timer,
  history,
  calendar,
  milestone,
  user,
  users,
  bot,
  "arrow-right": arrowRight,
  "arrow-left": arrowLeft,
  "arrow-up": arrowUp,
  "arrow-down": arrowDown,
  "arrow-up-right": arrowUpRight,
  "arrow-down-right": arrowDownRight,
  "arrow-right-left": arrowRightLeft,
  "chevron-right": chevronRight,
  "chevron-down": chevronDown,
  "trending-up": trendingUp,
  "trending-down": trendingDown,
  repeat,
  "refresh-cw": refreshCw,
  "rotate-ccw": rotateCcw,
  split,
  merge,
  workflow,
  route,
  server,
  database,
  cloud,
  cpu,
  "hard-drive": hardDrive,
  "memory-stick": memoryStick,
  network,
  globe,
  lock,
  "lock-open": lockOpen,
  "key-round": keyRound,
  container,
  box,
  layers,
  plug,
  webhook,
  monitor,
  smartphone,
  "chart-column": chartColumn,
  "chart-line": chartLine,
  "chart-pie": chartPie,
  activity,
  gauge,
  percent,
  target,
  trophy,
  "dollar-sign": dollarSign,
  search,
  filter,
  settings,
  "sliders-horizontal": slidersHorizontal,
  wrench,
  hammer,
  rocket,
  sparkles,
  lightbulb,
  eye,
  link,
  "external-link": externalLink,
  list,
  "list-checks": listChecks,
  "list-todo": listTodo,
  kanban,
  "layout-dashboard": layoutDashboard,
  "message-square": messageSquare,
  "book-open": bookOpen,
  star,
  "trash-2": trash2,
  pencil,
  plus,
  minus,
  copy,
  download,
  upload,
  play,
  pause,
};

export const VISUAL_ICON_TABLE: VisualIconTable = iconTableFromModules(MODULES);
