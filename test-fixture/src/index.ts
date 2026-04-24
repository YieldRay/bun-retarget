import { readFileSync } from "fs";
import { join } from "node:path";
import { merge } from "lodash-es";
import { add } from "./util.ts";

const data = readFileSync(join(".", "data.json"), "utf-8");
const merged = merge({ a: 1 }, { b: add(1, 2) });
console.log(data, merged);
