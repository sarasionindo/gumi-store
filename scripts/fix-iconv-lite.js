
const fs = require("fs");
const path = require("path");

const packagePath = path.join(
  __dirname,
  "..",
  "node_modules",
  "iconv-lite",
  "package.json"
);

const pkg = JSON.parse(fs.readFileSync(packagePath, "utf8"));

if (pkg.browser) {
  delete pkg.browser;
  fs.writeFileSync(
    packagePath,
    JSON.stringify(pkg, null, 2) + "\n"
  );
  console.log("GUMI STORE: iconv-lite browser config fixed.");
} else {
  console.log("GUMI STORE: iconv-lite already fixed.");
}
