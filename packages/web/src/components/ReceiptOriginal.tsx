import { useState } from 'react';
import { ContentType, type ReceiptDetail } from '@/api';
import { Button } from '@/components/ui/button';

// The URL comes from our own API (a presigned S3 GET). Any https form of it works (regional,
// dualstack, accelerate); no credentials or port, so it can't smuggle a login into the request.
function isOriginalUrl(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol, username, password, port } = new URL(url);
  return protocol === 'https:' && !username && !password && !port;
}

function ReceiptImage({ url, processing }: { url: string; processing: boolean }) {
  const [initialUrl] = useState(url);
  const [loadedUrl, setLoadedUrl] = useState<string>();
  const [failedUrl, setFailedUrl] = useState<string>();
  // A failed URL is retried once the next refetch brings a new one, so an expired URL recovers
  // and a file that can never load costs one attempt per refetch, not a loop.
  const previewUrl = loadedUrl ?? (processing ? initialUrl : url);
  if (failedUrl === previewUrl || !isOriginalUrl(previewUrl)) {
    return (
      <p role="status" className="text-sm text-gray-600">
        Die Vorschau ist nicht verfügbar.
      </p>
    );
  }
  return (
    <img
      src={previewUrl}
      alt="Original des Kassenzettels"
      referrerPolicy="no-referrer"
      onLoad={() => setLoadedUrl(previewUrl)}
      onError={() => setFailedUrl(previewUrl)}
      className="max-h-[36rem] max-w-full rounded object-contain"
    />
  );
}

function ReceiptPdfFrame({ url }: { url: string }) {
  // Keep the viewer open when a receipt poll rotates its presigned URL.
  const [previewUrl] = useState(url);
  if (!navigator.pdfViewerEnabled) {
    return <p className="text-sm text-gray-600">Öffne das PDF in einem neuen Tab.</p>;
  }
  return (
    <iframe
      src={previewUrl}
      title="PDF-Vorschau des Kassenzettels"
      referrerPolicy="no-referrer"
      className="h-[65vh] min-h-64 w-full rounded border border-gray-200"
    />
  );
}

export function ReceiptOriginal({
  url,
  contentType,
  fresh,
  processing
}: {
  // Kept current by the detail query's refetch (ORIGINAL_URL_REFRESH_INTERVAL), so the link
  // and a newly opened preview always get a live URL.
  url: ReceiptDetail['image_url'];
  // As uploaded; null for receipts from before it was stored (#78), shown as an image.
  contentType: ReceiptDetail['content_type'];
  // The URL comes from a request made since the page opened, not from the cache. A cached URL
  // may have expired (they last 5 minutes), and a PDF viewer can't tell: it would show S3's
  // error page. An image notices the failed load and shows the message instead.
  fresh: boolean;
  processing: boolean;
}) {
  const usable = isOriginalUrl(url);
  const pdf = contentType === ContentType.ApplicationPdf;
  const [visible, setVisible] = useState(false);
  return (
    <div className="flex flex-col items-start gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" aria-expanded={visible} onClick={() => setVisible((v) => !v)}>
          {visible ? 'Originalbeleg ausblenden' : 'Originalbeleg anzeigen'}
        </Button>
        {usable && (
          <a href={url} target="_blank" rel="noopener noreferrer" className="text-sm underline">
            {pdf ? 'PDF öffnen' : 'Original öffnen'} <span className="sr-only">(neuer Tab)</span>
          </a>
        )}
      </div>
      {visible && (
        <>
          <div role="status" className="text-sm text-gray-600">
            {!usable && 'Die Vorschau ist nicht verfügbar.'}
            {usable && pdf && !fresh && 'Das Original wird geladen…'}
          </div>
          {usable && pdf && fresh && <ReceiptPdfFrame url={url} />}
          {usable && !pdf && <ReceiptImage url={url} processing={processing} />}
        </>
      )}
    </div>
  );
}
