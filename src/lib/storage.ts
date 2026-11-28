
const supabaseUrl = process.env.SUPABASE_URL!;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const bucket = process.env.SUPABASE_STORAGE_BUCKET || "po-pdfs";

function headers(extra: Record<string, string> = {}) {
  return {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    ...extra,
  };
}

export async function uploadPDF(path: string, file: Buffer) {
  const response = await fetch(
    `${supabaseUrl}/storage/v1/object/${bucket}/${path}`,
    {
      method: "POST",
      headers: headers({
        "Content-Type": "application/pdf",
        "x-upsert": "false",
      }),
      body: new Uint8Array(file),
    }
  );

  if (!response.ok) {
    throw new Error(`Storage upload failed: ${await response.text()}`);
  }
}

export async function createSignedPDFUrl(path: string) {
  const response = await fetch(
    `${supabaseUrl}/storage/v1/object/sign/${bucket}/${path}`,
    {
      method: "POST",
      headers: headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({ expiresIn: 300 }),
    }
  );

  if (!response.ok) {
    throw new Error(`Signed URL failed: ${await response.text()}`);
  }

  const data = await response.json();
  return `${supabaseUrl}/storage/v1${data.signedURL}`;
}

export async function downloadPDF(path: string) {
  const response = await fetch(
    `${supabaseUrl}/storage/v1/object/${bucket}/${path}`,
    { headers: headers() }
  );

  if (!response.ok) {
    throw new Error("Unable to download stored PDF");
  }

  return Buffer.from(await response.arrayBuffer());
}
