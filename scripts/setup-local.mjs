import { randomBytes, scryptSync } from "node:crypto";
import { chmod, lstat, readFile, rename, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const target = fileURLToPath(new URL("../.env.local", import.meta.url));
const usernames = ["amit", "service", "office", "or"];
let previous = "";
try {
  if (!(await lstat(target)).isFile())
    throw new Error("Expected a regular .env.local file");
  previous = await readFile(target, "utf8");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const local = parseEnv(previous);
let configured = previous;
function setValue(key, value) {
  const line = key + "=" + value;
  const field = new RegExp("^" + key + "=.*$", "m");
  configured = field.test(configured)
    ? configured.replace(field, () => line)
    : (configured.trimEnd() ? configured.trimEnd() + "\n" : "") + line + "\n";
}

const initialPasswords = [];
if (!process.env.APP_USERS_JSON?.trim()) {
  let users;
  try {
    users = JSON.parse(local.APP_USERS_JSON?.trim() || "{}");
    if (
      users === null ||
      Array.isArray(users) ||
      typeof users !== "object" ||
      Object.entries(users).some(
        ([name, credential]) =>
          !usernames.includes(name) ||
          typeof credential !== "string" ||
          !/^[a-f\d]{32}:[a-f\d]{128}$/i.test(credential),
      )
    ) {
      throw new Error();
    }
  } catch {
    throw new Error(
      "Expected APP_USERS_JSON to contain one-line JSON with named account verifiers. Existing local settings were preserved.",
    );
  }
  for (const username of usernames) {
    if (Object.hasOwn(users, username)) continue;
    const password = randomBytes(18).toString("base64url");
    const salt = randomBytes(16);
    const key = scryptSync(password, salt, 64);
    users[username] = salt.toString("hex") + ":" + key.toString("hex");
    initialPasswords.push("# Local login " + username + " = " + password);
  }
  if (initialPasswords.length) {
    setValue("APP_USERS_JSON", "'" + JSON.stringify(users) + "'");
    configured =
      configured.trimEnd() + "\n\n" + initialPasswords.join("\n") + "\n";
  }
}
if (!local.SESSION_SECRET?.trim() && !process.env.SESSION_SECRET?.trim()) {
  setValue("SESSION_SECRET", randomBytes(48).toString("base64url"));
}

if (configured !== previous) {
  const temporary = target + "." + randomBytes(8).toString("hex") + ".tmp";
  await writeFile(temporary, configured, { flag: "wx", mode: 0o600 });
  await rename(temporary, target);
}
if (configured) await chmod(target, 0o600);
console.log(
  initialPasswords.length
    ? "Local accounts configured. Newly generated passwords are listed in the private .env.local comments marked Local login."
    : "Local setup complete. Existing credentials have been preserved.",
);
