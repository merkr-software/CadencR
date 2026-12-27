import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { fixture, hash } from "./official-plugin-fixtures.mjs";

export const lspTag = "lsp-typescript-language-server-v0.1.1";

const entryPath = "lib/cli.mjs";
const contents = {
  [entryPath]: "throw new Error('inert test fixture must never execute')",
  "node_modules/typescript/lib/tsc.js": "inert",
};

/** One canonical ustar member: owner, times and link names zeroed. */
function tarMember(name, text) {
  const data = Buffer.from(text);
  const header = Buffer.alloc(512);
  const octal = (value, at, length) => header.write(value.toString(8).padStart(length, "0"), at);
  header.write(name, 0);
  octal(0o644, 100, 7);
  octal(0, 108, 7);
  octal(0, 116, 7);
  octal(data.length, 124, 11);
  octal(0, 136, 11);
  header.write("        0", 148);
  header.write("ustar\0" + "00", 257);
  octal(
    header.reduce((sum, byte) => sum + byte, 0),
    148,
    6,
  );
  header.writeUInt8(0, 154);
  return Buffer.concat([header, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
}

/** The bytes a build would produce for `contents`, and the lock that reviews them. */
function builtArchive(reviewedLock) {
  const lock = structuredClone(reviewedLock);
  for (const source of lock.sources) {
    const prefix = source.destination === "." ? "" : `${source.destination}/`;
    source.files = Object.entries(contents)
      .filter(([name]) => (prefix ? name.startsWith(prefix) : name === entryPath))
      .map(([name, text]) => ({
        path: name.slice(prefix.length),
        sha256: hash(text),
        size: text.length,
        mode: "100644",
      }));
    source.expanded_size = source.files.reduce((sum, file) => sum + file.size, 0);
  }
  const members = Object.entries(contents).map(([name, text]) => tarMember(name, text));
  return { lock, archive: gzipSync(Buffer.concat([...members, Buffer.alloc(1024)])) };
}

/** A `cadencr` double that validates its arguments and "packs" the reviewed archive. */
function writeCli(root, canonical) {
  writeFileSync(
    join(root, "cli"),
    `#!/usr/bin/env python3
import hashlib,json,os,pathlib,sys
assert 'SECRET_TEST' not in os.environ
args=sys.argv[1:]
with open('${root}/calls','a') as log: log.write(json.dumps(args)+'\\n')
if args[:2]==['plugin','validate']:
 assert len(args)==7 and args[3]=='--kind' and args[4]=='lsp' and args[5]=='--target' or (
   len(args)==9 and args[3:6]==['--kind','lsp','--target'] and args[7]=='--archive')
 metadata=json.loads((pathlib.Path(args[2])/'lsp.json').read_bytes())
 assert set(metadata['package']['lsp']['distribution']['binary'])=={'linux-x86_64','darwin-aarch64','darwin-x86_64'}
 assert all(target.get('node_min_version')=='20.0.0' for target in metadata['package']['lsp']['distribution']['binary'].values())
 sys.exit(0)
if args[:2]==['registry','plan-publication']:
 pathlib.Path(args[args.index('--output')+1]).write_text('{}');sys.exit(0)
assert args[:2]==['registry','pack-lsp']
assert args[args.index('--runtime')+1]=='node'
assert args[args.index('--entry')+1]=='${entryPath}'
source=pathlib.Path(args[args.index('--directory')+1]);output=pathlib.Path(args[args.index('--output')+1])
assert not (source/'lsp.json').exists()
data=pathlib.Path('${canonical}').read_bytes();output.write_bytes(data)
entry=(source/'${entryPath}').read_bytes()
print(json.dumps(dict(kind='lsp',target=args[args.index('--target')+1],archive=str(output),
 sha256=hashlib.sha256(data).hexdigest(),size=len(data),entry='${entryPath}',
 entry_sha256=hashlib.sha256(entry).hexdigest(),entry_size=len(entry),runtime='node')))
`,
    { mode: 0o700 },
  );
}

/** The reviewed TypeScript package around a small inert archive, which a build store supplies. */
export function lspFixture(t) {
  const base = fixture(t, "provider");
  const policy = JSON.parse(readFileSync("plugins/release-policy.json"));
  const entry = structuredClone(policy.plugins["lsp-typescript-language-server"]);
  const files = base.files;
  base.policy.plugins = { "lsp-typescript-language-server": entry };

  const { directory } = Object.values(entry.payloads)[0];
  const lockPath = `${directory}/source-lock.json`;
  const { lock, archive } = builtArchive(JSON.parse(readFileSync(lockPath)));
  const digest = hash(archive);
  files[lockPath] = JSON.stringify(lock);
  for (const payload of Object.values(entry.payloads)) {
    payload.files["bundle.tar.gz"].sha256 = digest;
    payload.files["source-lock.json"].sha256 = hash(files[lockPath]);
  }
  const template = JSON.parse(readFileSync(entry.package));
  for (const target of Object.values(template.package.lsp.distribution.binary))
    Object.assign(target, {
      sha256: digest,
      size: archive.length,
      entry_sha256: hash(contents[entryPath]),
      entry_size: contents[entryPath].length,
    });
  files[entry.package] = JSON.stringify(template);

  if (entry.media) {
    const mediaDir = entry.media.manifest.replace(/\/media\.json$/, "");
    for (const name of Object.keys(entry.media.files))
      files[`${mediaDir}/${name}`] = {
        base64: readFileSync(join(mediaDir, name)).toString("base64"),
      };
  }
  const store = join(base.root, "store");
  mkdirSync(store);
  writeFileSync(join(store, digest), archive);
  mkdirSync(join(base.root, "plugins"));
  const save = () => {
    files["plugins/release-policy.json"] = JSON.stringify(base.policy);
    writeFileSync(
      join(base.root, "plugins/release-policy.json"),
      files["plugins/release-policy.json"],
    );
    base.save();
  };
  save();
  writeCli(base.root, join(store, digest));
  return {
    ...base,
    entry,
    save,
    store,
    archive: { path: `${directory}/bundle.tar.gz`, bytes: archive, digest },
    plugin: "lsp-typescript-language-server",
    version: "0.1.1",
    run: (from = store) => base.run(lspTag, {}, true, undefined, from),
  };
}
