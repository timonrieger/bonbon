import { useAuthenticator } from '@aws-amplify/ui-react';
import { ChevronDown, CircleUser, LogOut, Trash2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { buttonStyles } from '@/components/buttonStyles';
import { DeleteAccountDialog } from '@/components/DeleteAccountDialog';

// Disclosure menu for account actions. Account deletion lives here so it stays
// out of the main view (#81).
export function AccountMenu({ onDeletionAccepted }: { onDeletionAccepted: () => void }) {
  const { signOut, user } = useAuthenticator((context) => [context.user]);
  // Users sign in with their email (UsernameAttributes: email), so the login id is the email.
  const userEmail = user?.signInDetails?.loginId ?? '';
  const [open, setOpen] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const menuId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  // The toggle is also the trigger the delete dialog returns focus to.
  const toggleRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;

    // Clicking or tabbing outside closes the menu.
    function closeOnOutside(event: Event) {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      setOpen(false);
      toggleRef.current?.focus();
    }

    document.addEventListener('pointerdown', closeOnOutside);
    document.addEventListener('focusin', closeOnOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutside);
      document.removeEventListener('focusin', closeOnOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={toggleRef}
        type="button"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((current) => !current)}
        className={`${buttonStyles.secondary} inline-flex items-center gap-2`}
      >
        <CircleUser className="size-4 shrink-0" aria-hidden="true" />
        Konto
        <ChevronDown className="size-4 shrink-0" aria-hidden="true" />
      </button>

      <div
        id={menuId}
        hidden={!open}
        className="absolute right-0 z-10 mt-2 w-64 max-w-[calc(100vw-2rem)] rounded border border-gray-200 bg-white p-3 shadow-lg"
      >
        {userEmail && (
          <p className="break-words text-sm text-gray-600">
            Angemeldet als <span className="font-medium text-gray-900">{userEmail}</span>
          </p>
        )}
        <ul className="mt-3 flex flex-col items-start gap-3">
          <li>
            <button
              type="button"
              onClick={signOut}
              className={`${buttonStyles.text} inline-flex items-center gap-2`}
            >
              <LogOut className="size-4 shrink-0" aria-hidden="true" />
              Abmelden
            </button>
          </li>
          <li className="w-full border-t border-gray-200 pt-3">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setShowDeleteDialog(true);
              }}
              className={`${buttonStyles.dangerText} inline-flex items-center gap-2`}
            >
              <Trash2 className="size-4 shrink-0" aria-hidden="true" />
              Konto löschen
            </button>
          </li>
        </ul>
      </div>

      {showDeleteDialog && user && (
        <DeleteAccountDialog
          userId={user.userId}
          userEmail={userEmail}
          triggerRef={toggleRef}
          onClose={() => setShowDeleteDialog(false)}
          onAccepted={() => {
            onDeletionAccepted();
            signOut();
          }}
        />
      )}
    </div>
  );
}
