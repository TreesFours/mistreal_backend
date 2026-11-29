// @types/pdfkit wasn't reliably resolving on Render even once pdfkit's own
// module resolution was fixed (pinned to 0.19.1) -- this app's usage is
// three basic calls (new PDFDocument(), .fontSize().text(), .end()), so a
// plain ambient module is a fine tradeoff for a build that isn't gambling
// on a types package's own resolution quirks in an environment this repo
// can't directly inspect.
declare module 'pdfkit';
