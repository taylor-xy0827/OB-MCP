// Headless 0.0.14 resets --file-types "" to the default attachment types.
// Set an explicit empty list on a fresh, stopped client before its first sync.
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(process.env.HOME, ".config/obsidian-headless/sync");
const name = process.argv[2];
const configs = fs.readdirSync(root)
  .map(id => path.join(root, id, "config.json"))
  .filter(file => fs.existsSync(file))
  .map(file => ({ file, config: JSON.parse(fs.readFileSync(file, "utf8")) }))
  .filter(({ config }) => config.vaultName === name && config.vaultPath === "/vault");

if (!name || configs.length !== 1 || fs.readdirSync("/vault").length !== 0) {
  throw new Error("Expected one matching vault and an empty /vault before first sync");
}
const { file, config } = configs[0];
const temp = file + ".tmp";
config.allowTypes = [];
fs.writeFileSync(temp, JSON.stringify(config, null, 2), { mode: 0o600, flag: "wx" });
fs.renameSync(temp, file);
