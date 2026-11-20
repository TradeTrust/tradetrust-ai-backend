import assert from "node:assert/strict";
import test from "node:test";
import { pdfPageImages, pdfPageText } from "../src/pdfPages";

const SAMPLE = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n4 0 obj<</Length 68>>stream\nBT /F1 18 Tf 40 120 Td (Name: Treasury) Tj 0 -28 Td (Address: 1 Main St) Tj ET\nendstream\nendobj\ntrailer<</Root 1 0 R>>\n%%EOF",
);

test("a pdf page becomes a png the model can read as an image", async () => {
  const pages = await pdfPageImages(SAMPLE);
  assert.equal(pages.length, 1);
  assert.equal(pages[0].subarray(0, 4).toString("hex"), "89504e47");
});

test("a pdf page's text is what the text model reads", async () => {
  const text = await pdfPageText(SAMPLE);
  assert.match(text, /Name: Treasury/);
  assert.match(text, /Address: 1 Main St/);
});
