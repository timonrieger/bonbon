import { LayoutDashboard, Users } from 'lucide-react';
import { Link, useMatch } from 'react-router';

const linkStyles =
  'inline-flex items-center gap-2 rounded text-sm text-gray-700 hover:text-black focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';
const activeLinkStyles = 'font-semibold text-black underline underline-offset-4';

// «Haushalt» and «Dashboard» need a household, so they only show inside one.
// The home page is the household picker itself.
export function MainNav() {
  const householdMatch = useMatch('/households/:householdId/*');
  const householdPageMatch = useMatch('/households/:householdId');
  const dashboardMatch = useMatch('/households/:householdId/dashboard');
  const householdId = householdMatch?.params.householdId;

  return (
    <nav aria-label="Hauptnavigation" className="flex flex-wrap items-center gap-x-5 gap-y-2">
      <Link
        to="/"
        aria-current={householdId ? undefined : 'page'}
        className="rounded text-xl font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
      >
        Bonbon
      </Link>
      {householdId && (
        <>
          <Link
            to={`/households/${householdId}`}
            // Receipt pages belong to the household page, so «Haushalt» stays highlighted there.
            aria-current={householdPageMatch ? 'page' : undefined}
            className={`${linkStyles} ${dashboardMatch ? '' : activeLinkStyles}`}
          >
            <Users className="size-4 shrink-0" aria-hidden="true" />
            Haushalt
          </Link>
          <Link
            to={`/households/${householdId}/dashboard`}
            aria-current={dashboardMatch ? 'page' : undefined}
            className={`${linkStyles} ${dashboardMatch ? activeLinkStyles : ''}`}
          >
            <LayoutDashboard className="size-4 shrink-0" aria-hidden="true" />
            Dashboard
          </Link>
        </>
      )}
    </nav>
  );
}
