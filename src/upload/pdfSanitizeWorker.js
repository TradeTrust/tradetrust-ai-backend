const { parentPort, workerData } = require("worker_threads");
const { sanitizePdf } = require("./pdfSanitize");

sanitizePdf(workerData)
  .then((pdf) => {
    parentPort.postMessage({ ok: true, pdf });
  })
  .catch(() => {
    parentPort.postMessage({ ok: false });
  });
