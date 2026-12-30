//! Developer tools that act on the project they run in, and shell builtins
//! without rules of their own.

/// Anything that is in no list of `names` is confirmed in Auto Review.
pub(super) const DEVELOPER_TOOLS: &str = "
. act actionlint adb agy alias ansible-lint antigravity ar asdf astro autoload aws az
bazel bg bind biome black brew buf builtin bundle bunx bzip2 cadencr caller cargo cc ci
clang clang++ clang-format claude clear cloc cmake code codegraph codesign codex command
compgen compinit complete composer conda convert corepack cosign cross-env ctest cwebp cursor
cursor-agent cypress dart deadcode devbox dig direnv disown ditto dive docker doppler
dot dotenv dotnet emulator enable env-cmd esbuild eslint eval exec fastlane ffmpeg
ffprobe fg flake8 flutter fnm footprint free function g++ gcc gcloud gem getconf getopts
gh git git-lfs glab gmake go gofmt golangci-lint gpg gradle gradlew groups gunzip gzcat gzip
hadolint hash hatch heap helm host htop http hub hugo husky identify ifconfig infisical infocmp iostat
ip isort java javac jest journalctl jupyter jj jobs just knip kotlinc ktlint kubectl kustomize ld leaks
lefthook lerna lighthouse lintrunner locale log logout lsb_release magick make mamba man mapfile
mdfind markdownlint memory_pressure meson minikube minisign mise mix mkdocs mktemp mvn mvnw
mypy mysql nc nerdctl netlify netstat next ninja nix nix-shell node-gyp nox npm nproc
npx nslookup ntpq nvm nx op open opencode openssl oxfmt oxlint pandoc patch pbcopy
pbpaste pdftotext pdm perf pg_dump pg_isready phpunit ping pip pip3 pipenv pipx pixi
pkg-config playwright plutil pnpm pod podman poetry pre-commit prettier prisma protoc
psql pstree pulumi pwdx pyenv pylint pyright pytest rails rake rbenv readarray redis-cli
rimraf rollup rspec rubocop ruff rust-analyzer rustc rustfmt rustup rye sample say
sccache scp security semgrep sentry setopt sftp shellcheck shfmt shopt shx simctl sips source sqlite3 sqlx
ss storybook stty stylelint supabase suspend svn swc sw_vers swift swiftc swiftformat
swiftlint sync sysctl system_profiler tailwindcss telnet terraform times tldr tofu tokei
top tox tput traceroute trap tree-sitter trivy ts-prune tsc tsup turbo typos ulimit
umask unalias unsetopt unxz unzstd uptime uuidgen uv uvx vercel vite vitest vm_stat
vmmap wasm-pack watchman webpack whois wrangler xattr xcode-select xcodebuild xcodegen
xcrun xz yarn yes zcat zip zipinfo zstd
";
