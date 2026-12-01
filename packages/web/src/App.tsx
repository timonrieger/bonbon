import { Authenticator } from '@aws-amplify/ui-react';
import { useLayoutEffect, useState } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router';
import { AccountMenu } from '@/components/AccountMenu';
import { AuthenticatedSession } from '@/components/AuthenticatedSession';
import { buttonStyles } from '@/components/buttonStyles';
import { MainNav } from '@/components/MainNav';
import { DashboardPage } from '@/pages/DashboardPage';
import { HomePage } from '@/pages/HomePage';
import { HouseholdPage } from '@/pages/HouseholdPage';
import { ReceiptPage } from '@/pages/ReceiptPage';

export function App({ setDeletionAccepted }: { setDeletionAccepted: (accepted: boolean) => void }) {
  // App mounts inside a new authenticated session, after the signed-out notice.
  useLayoutEffect(() => {
    setDeletionAccepted(false);
  }, [setDeletionAccepted]);

  return (
    <div className="mx-auto max-w-3xl p-4">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <MainNav />
        <AccountMenu onDeletionAccepted={() => setDeletionAccepted(true)} />
      </header>

      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/households/:householdId" element={<HouseholdPage />} />
        <Route path="/households/:householdId/receipts/:receiptId" element={<ReceiptPage />} />
        <Route path="/households/:householdId/dashboard" element={<DashboardPage />} />
      </Routes>
    </div>
  );
}

export function Bonbon() {
  const [deletionAccepted, setDeletionAccepted] = useState(false);

  return (
    <>
      <div role="status" className={deletionAccepted ? 'mx-auto max-w-3xl p-4' : undefined}>
        {deletionAccepted && (
          <p className="rounded bg-green-50 p-3 text-sm text-green-900">
            Dein Löschauftrag wurde angenommen. Die Löschung wird im Hintergrund verarbeitet.
          </p>
        )}
      </div>
      {deletionAccepted && (
        <div className="mx-auto max-w-3xl px-4">
          <button
            type="button"
            className={buttonStyles.text}
            onClick={() => setDeletionAccepted(false)}
          >
            Meldung schliessen
          </button>
        </div>
      )}
      <Authenticator>
        <AuthenticatedSession>
          <BrowserRouter>
            <App setDeletionAccepted={setDeletionAccepted} />
          </BrowserRouter>
        </AuthenticatedSession>
      </Authenticator>
    </>
  );
}
