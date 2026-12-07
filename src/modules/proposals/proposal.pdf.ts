import puppeteer from "puppeteer";

export function proposalPdfFilename(title: string, reference: string) {
  const safe = (value: string, limit: number) => value.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, limit);
  return `EduBridge-${safe(title, 100) || "Project"}-${safe(reference, 60) || "Proposal"}.pdf`;
}

// Bound concurrent Chromium processes per backend worker.
let active = 0;
export class PdfBusyError extends Error {}
export async function renderProposalPdf(html: string): Promise<Buffer> {
  if (active >= 2) throw new PdfBusyError("PDF service is busy. Please try again.");
  active++;
  try {
    const browser = await puppeteer.launch({ headless: true, timeout: 30000,
      ...(process.env.PROPOSAL_CHROME_PATH ? { executablePath: process.env.PROPOSAL_CHROME_PATH } : {}),
    });
    try {
      const page = await browser.newPage();
      await page.setJavaScriptEnabled(false);
      await page.setRequestInterception(true);
      page.on("request", request => {
        const action = request.url().startsWith("data:image/") ? request.continue() : request.abort();
        void action.catch(() => {});
      });
      await page.setContent(html, { waitUntil: "load", timeout: 15000 });
      return Buffer.from(await page.pdf({ format: "A4", preferCSSPageSize: true, printBackground: true, timeout: 30000 }));
    } finally { await browser.close(); }
  } finally { active--; }
}
