import assert from "node:assert/strict";
import test from "node:test";
import { createCanvas } from "@napi-rs/canvas";
import { embedMarkImages, readMarkBox } from "../src/markImage";

test("a stamp box is copied from the page instead of invented base64", async () => {
  const canvas = createCanvas(100, 100);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, 100, 100);
  ctx.fillStyle = "#e03030";
  ctx.fillRect(60, 70, 20, 12);
  const page = canvas.toBuffer("image/png");
  const embedded = await embedMarkImages(
    '<div><img data-field="sampleStamp" alt="stamp" data-box="1,60,70,20,12"></div>',
    [page],
  );
  assert.equal(embedded.template.includes("data-box"), false);
  assert.match(embedded.template, /src="data:image\/png;base64,/);
  const url = embedded.urls.get("sampleStamp") || "";
  const bytes = Buffer.from(url.replace(/^data:image\/png;base64,/, ""), "base64");
  assert.equal(bytes.subarray(0, 4).toString("hex"), "89504e47");
  assert.equal(readMarkBox("1,60,70,20,12")?.w, 20);
  assert.equal(readMarkBox("nope"), null);
});
