import { useEffect, useRef, useState } from 'react';
import { ContentType, type ReceiptDetail } from '@/api';
import { Button } from '@/components/ui/button';

// The URL comes from our own API (a presigned S3 GET). Any https form of it works (regional,
// dualstack, accelerate); no credentials or port, so it can't smuggle a login into the request.
function isOriginalUrl(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol, username, password, port } = new URL(url);
  return protocol === 'https:' && !username && !password && !port;
}

// Presigned S3 URLs expire after 5 minutes. Treat a URL as expired at 4 minutes to stay ahead
// of expiry. This constant is intentionally shorter than the actual lifetime.
const URL_LIFETIME_MS = 4 * 60_000;

// Maximum number of consecutive load-error renewals for image previews.
const MAX_IMAGE_RETRIES = 3;

function ReceiptImage({
  url,
  processing,
  onExpired
}: {
  url: string;
  processing: boolean;
  onExpired: () => void;
}) {
  const [initialUrl] = useState(url);
  const [loadedUrl, setLoadedUrl] = useState<string>();
  const [failedUrl, setFailedUrl] = useState<string>();
  // Count how many consecutive renewals have been triggered by load errors.
  const errorRetries = useRef(0);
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
      onLoad={() => {
        errorRetries.current = 0;
        setLoadedUrl(previewUrl);
      }}
      onError={() => {
        setFailedUrl(previewUrl);
        // A failed image load likely means the URL expired; request a fresh one, but
        // stop after MAX_IMAGE_RETRIES to avoid an infinite error/renew/error cycle.
        if (errorRetries.current < MAX_IMAGE_RETRIES) {
          errorRetries.current += 1;
          onExpired();
        }
      }}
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
  revision,
  url,
  contentType,
  fresh,
  processing,
  onRenew
}: {
  revision: number;
  url: ReceiptDetail['image_url'];
  // As uploaded; null for receipts from before it was stored (#78), shown as an image.
  contentType: ReceiptDetail['content_type'];
  // The URL comes from a request made since the page opened, not from the cache. A cached URL
  // may have expired (they last 5 minutes), and a PDF viewer can't tell: it would show S3's
  // error page. An image notices the failed load and shows the message instead.
  fresh: boolean;
  processing: boolean;
  // Call onRenew to request a fresh URL. The caller must invoke onDone() when the attempt
  // settles (whether it succeeded or failed) so this component can reset its renewal state.
  onRenew: (onDone: (succeeded: boolean) => void) => void;
}) {
  const usable = isOriginalUrl(url);
  const pdf = contentType === ContentType.ApplicationPdf;
  const [visible, setVisible] = useState(false);
  // True while a renewal request is in flight. Used to suppress the PDF iframe (which can't
  // detect a stale URL) and to gate new renewal requests. Stored in a ref so the auto-renewal
  // effect does not re-run when it changes — which would cause an infinite loop on failure.
  const renewingRef = useRef(false);
  // A separate state value is exposed only where a render update is needed (PDF suppression,
  // status message). It mirrors renewingRef but does not drive the renewal-scheduling effect.
  const [renewingDisplay, setRenewingDisplay] = useState(false);
  // Timestamp when the current URL was received, used to detect expiry without storing stale
  // closure values in effect deps.
  const urlFetchedAt = useRef<number | null>(null);
  // Stable ref so effects don't re-run when the callback identity changes.
  const onRenewRef = useRef(onRenew);
  onRenewRef.current = onRenew;
  // A pending tab opened synchronously during link-click expiry handling; navigated on success.
  const pendingTabRef = useRef<Window | null>(null);

  /** True when the current URL has aged past our renewal threshold. */
  function isExpired(): boolean {
    return urlFetchedAt.current === null || Date.now() - urlFetchedAt.current >= URL_LIFETIME_MS;
  }

  /**
   * Request a URL renewal. The onDone callback resets renewal state and, if a tab was
   * opened speculatively, either navigates it to the fresh URL or closes it on failure.
   */
  function requestRenewal(pendingTab?: Window | null) {
    renewingRef.current = true;
    setRenewingDisplay(true);
    onRenewRef.current((succeeded) => {
      renewingRef.current = false;
      setRenewingDisplay(false);
      if (pendingTab && !pendingTab.closed) {
        if (succeeded) {
          // The fresh url prop is now available on the next render; we read it via the ref
          // below. Reading it here (from the closure) would use the stale value, so we
          // navigate via the ref instead.
          pendingTabRef.current = pendingTab;
        } else {
          pendingTab.close();
        }
      }
    });
  }

  // Record the fetch timestamp on each new URL arrival.
  // biome-ignore lint/correctness/useExhaustiveDependencies: urlFetchedAt is a ref; revision distinguishes successive renewals when fresh stays true
  useEffect(() => {
    if (!fresh) return;
    urlFetchedAt.current = Date.now();
  }, [fresh, revision]);

  // After a successful renewal, navigate any speculatively opened tab to the fresh URL.
  // biome-ignore lint/correctness/useExhaustiveDependencies: pendingTabRef is a ref
  useEffect(() => {
    const tab = pendingTabRef.current;
    if (!tab) return;
    pendingTabRef.current = null;
    if (!tab.closed && isOriginalUrl(url)) {
      tab.location.href = url;
    } else if (!tab.closed) {
      tab.close();
    }
  }, [url, revision]);

  // While the preview is visible, schedule auto-renewal before the URL expires.
  // If the URL is already expired when this runs (e.g. the tab was hidden), renew immediately.
  // Intentionally does NOT depend on renewingRef/renewingDisplay: adding it would cause the
  // effect to re-arm after every failed renewal and loop indefinitely.
  // biome-ignore lint/correctness/useExhaustiveDependencies: urlFetchedAt and renewingRef are refs; revision re-arms the timer after each renewal
  useEffect(() => {
    if (!visible || !usable || !fresh) return;

    const fetchedAt = urlFetchedAt.current;
    const elapsed = fetchedAt !== null ? Date.now() - fetchedAt : URL_LIFETIME_MS;
    const remaining = URL_LIFETIME_MS - elapsed;

    if (remaining <= 0) {
      if (!renewingRef.current) requestRenewal();
      return;
    }

    const id = setTimeout(() => {
      if (!renewingRef.current) requestRenewal();
    }, remaining);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, usable, fresh, revision]);

  /**
   * Before opening the preview, check whether the URL has expired and trigger renewal if so.
   * The visibility toggle is applied immediately so the user gets feedback right away.
   */
  function handleToggle() {
    if (!visible && usable && fresh && isExpired() && !renewingRef.current) {
      requestRenewal();
    }
    setVisible((v) => !v);
  }

  /**
   * Before opening the original in a new tab:
   * - If the URL is fresh and not expired, navigate directly (no popup blocker risk). The tab
   *   gets rel="noopener noreferrer" via the anchor; we additionally clear window.opener on
   *   the programmatically opened tab so the target page cannot navigate our window.
   * - A cached URL (fresh=false) must never be used directly: it may have expired hours ago
   *   and a PDF viewer would silently show S3's error page.
   * - If the URL needs renewal, open a blank tab now (preserving the user gesture so the
   *   browser allows it), then navigate it to the fresh URL once renewal succeeds. If renewal
   *   fails, the tab is closed. If a renewal is already in flight, the pending-tab mechanism
   *   already has the user covered; show a loading indicator and wait.
   */
  function handleLinkClick(event: React.MouseEvent<HTMLAnchorElement>) {
    if (fresh && !isExpired()) {
      // URL is valid; let the browser follow the anchor normally.
      return;
    }
    event.preventDefault();

    if (renewingRef.current) {
      // A renewal is already in flight. The pending-tab mechanism will navigate when it
      // settles, but only if a tab was opened during this renewal. If this click happened
      // after a previous in-flight renewal that had no pending tab (e.g. auto-renewal), open
      // a new speculative tab now so this click also gets served.
      if (!pendingTabRef.current) {
        const tab = window.open('', '_blank');
        if (tab) {
          tab.opener = null;
          pendingTabRef.current = tab;
        }
      }
      return;
    }

    // Open a blank tab now, while the browser still treats this as a trusted user gesture.
    const tab = window.open('', '_blank');
    if (tab) {
      // Clear opener so the loaded page cannot navigate our window.
      tab.opener = null;
      requestRenewal(tab);
    } else {
      // Popup was blocked; renew anyway so the next click (or the auto-open below) works.
      requestRenewal();
    }
  }

  const pdfReady = usable && pdf && fresh && !renewingDisplay;

  return (
    <div className="flex flex-col items-start gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" onClick={handleToggle}>
          {visible ? 'Originalbeleg ausblenden' : 'Originalbeleg anzeigen'}
        </Button>
        {usable && (
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            aria-disabled={renewingDisplay}
            onClick={handleLinkClick}
            className="text-sm underline"
          >
            {pdf ? 'PDF öffnen' : 'Original öffnen'} <span className="sr-only">(neuer Tab)</span>
          </a>
        )}
      </div>

      {visible && (
        <>
          <div role="status" className="text-sm text-gray-600">
            {!usable && 'Die Vorschau ist nicht verfügbar.'}
            {(renewingDisplay || (usable && pdf && !fresh)) && 'Das Original wird geladen…'}
          </div>
          {pdfReady && <ReceiptPdfFrame key={revision} url={url} />}
          {usable && !pdf && (
            <ReceiptImage
              key={revision}
              url={url}
              processing={processing}
              onExpired={() => {
                if (!renewingRef.current) requestRenewal();
              }}
            />
          )}
        </>
      )}
    </div>
  );
}
