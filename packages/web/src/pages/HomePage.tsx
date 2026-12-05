import { useAuthenticator } from '@aws-amplify/ui-react';
import { HttpError } from '@oazapfts/runtime';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { createHousehold, joinHousehold, listHouseholds } from '@/api';
import { useSessionMutation } from '@/components/AuthenticatedSession';
import { buttonStyles } from '@/components/buttonStyles';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { householdRoleLabel } from '@/householdRoleLabel';

function joinErrorMessage(error: Error) {
  if (!(error instanceof HttpError)) {
    return 'Beitreten war nicht möglich. Bitte versuche es erneut.';
  }

  switch (error.status) {
    case 404:
      return 'Der Code ist ungültig, abgelaufen oder wurde bereits verwendet.';
    case 409:
      return 'Du bist bereits Mitglied dieses Haushalts.';
    case 422:
      return 'Die Eingabe ist ungültig. Bitte prüfe den Einladungscode.';
    case 429:
      return 'Zu viele Versuche. Bitte probiere es später erneut.';
    default:
      return 'Beitreten war nicht möglich. Bitte versuche es erneut.';
  }
}

export function HomePage() {
  const { user } = useAuthenticator((context) => [context.user]);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const householdsQueryKey = ['households', user?.userId] as const;
  const households = useQuery({
    queryKey: householdsQueryKey,
    queryFn: ({ signal }) => listHouseholds({ signal }),
    enabled: user?.userId !== undefined
  });
  const create = useSessionMutation({
    mutationFn: (householdName: string) =>
      createHousehold({ createHouseholdRequest: { name: householdName } }),
    onSuccess: (household) => {
      const invalidation = queryClient.invalidateQueries({ queryKey: householdsQueryKey });
      navigate(`/households/${household.id}`);
      return invalidation;
    }
  });
  const join = useSessionMutation({
    mutationFn: (inviteCode: string) => joinHousehold({ joinRequest: { code: inviteCode } }),
    retry: false,
    onSuccess: (household) => {
      const invalidation = queryClient.invalidateQueries({ queryKey: householdsQueryKey });
      navigate(`/households/${household.id}`);
      return invalidation;
    }
  });

  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby="households-heading">
        <h1 id="households-heading" className="mb-3 text-2xl font-semibold">
          Meine Haushalte
        </h1>
        <Card>
          <CardContent>
            {households.isPending && (
              <p className="text-sm text-gray-600">Haushalte werden geladen…</p>
            )}
            {households.isError && (
              <p role="alert" className="text-sm text-red-600">
                {households.error.message}
              </p>
            )}
            {households.isSuccess && households.data.households.length === 0 && (
              <p className="text-sm text-gray-600">Du bist noch keinem Haushalt beigetreten.</p>
            )}
            {households.isSuccess && households.data.households.length > 0 && (
              <ul className="divide-y divide-border">
                {households.data.households.map((household) => (
                  <li
                    key={household.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                  >
                    <Link to={`/households/${household.id}`} className="font-medium underline">
                      {household.name}
                    </Link>
                    <span className="text-sm text-gray-600">
                      Deine Rolle: {householdRoleLabel(household.my_role)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </section>

      <section aria-labelledby="join-household-heading">
        <Card>
          <CardHeader>
            <CardTitle id="join-household-heading">Haushalt beitreten</CardTitle>
          </CardHeader>
          <CardContent>
            <form
              className="flex flex-col gap-2 sm:flex-row sm:items-end"
              onSubmit={(e) => {
                e.preventDefault();
                join.mutate(code);
              }}
            >
              <div className="flex-1">
                <label htmlFor="invite-code" className="mb-1 block text-sm">
                  Einladungscode
                </label>
                <input
                  id="invite-code"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  className="w-full rounded border px-3 py-2"
                />
              </div>
              <button
                type="submit"
                disabled={join.isPending || code.trim() === ''}
                className={`${buttonStyles.primary} inline-flex items-center justify-center gap-2`}
              >
                <UserPlus className="size-4 shrink-0" aria-hidden="true" />
                {join.isPending ? 'Wird beigetreten…' : 'Beitreten'}
              </button>
              {join.isError && (
                <p role="alert" className="text-sm text-red-600">
                  {joinErrorMessage(join.error)}
                </p>
              )}
            </form>
          </CardContent>
        </Card>
      </section>

      <section aria-labelledby="create-household-heading">
        <Card>
          <CardHeader>
            <CardTitle id="create-household-heading">Haushalt erstellen</CardTitle>
          </CardHeader>
          <CardContent>
            <form
              className="flex flex-col gap-2 sm:flex-row"
              onSubmit={(e) => {
                e.preventDefault();
                create.mutate(name.trim());
              }}
            >
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Name des Haushalts"
                className="flex-1 rounded border px-3 py-2"
              />
              <button
                type="submit"
                disabled={create.isPending || name.trim() === ''}
                className={`${buttonStyles.primary} inline-flex items-center justify-center gap-2`}
              >
                <Plus className="size-4 shrink-0" aria-hidden="true" />
                Haushalt erstellen
              </button>
              {create.isError && <p className="text-red-600">{create.error.message}</p>}
            </form>
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
