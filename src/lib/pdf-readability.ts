export const unreadablePDFMessage="This PDF can't be read automatically (scanned or garbled). Please enter details manually.";
export function isReadablePDFText(text:string){const count=text.trim().length;const ratio=(text.match(/[A-Za-z0-9 .,:₹/-]/g)||[]).length/Math.max(text.length,1);return count>=40&&ratio>=0.85&&/(purchase\s*order|\btotal\b|\bqty\b|\bpo\b)/i.test(text);}
