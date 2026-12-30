import { settingsHash, settingsSectionsFor, useCan, useShellStore, type SettingsSection } from '../features/platform';
import { ChangePassword, DeleteAccount, Security, TwoFactorSettings } from '../features/accounts';
import { People } from '../features/accounts';
import { Invites } from '../features/accounts';
import { InstanceAddresses } from '../features/accounts';
import { InstanceUpdates, InstanceWatch } from '../features/instances';
import { Notifications } from '../features/accounts';
import { OtherSessions, SignedInSessions } from '../features/accounts';
import { OwnFiles } from '../features/files'
import { CollaboratorSignIns, KoalaPeople } from '../features/projects'
import { CloudAccounts, DriveConnection, GoogleDriveCard, KoalaSection, ProvisioningCard } from '../features/infrastructure';
import { KoalaMachine } from '../features/machines';
import { ModelProviders } from '../features/models';
import { AlertsWatched } from '../features/monitoring';
import { Card } from '../shared/components/Card';
import { PageHeader } from '../shared/components/PageHeader';

const link = 'rounded-md px-3 py-2 text-sm whitespace-nowrap';

export default function SettingsView({ section }: { section: SettingsSection }) {
  const user = useShellStore((s) => s.user);
  const can = useCan();

  if (!user) return null;

  return (
    <div className="mx-auto w-full max-w-[1100px]">
      <PageHeader title="Settings" about="You, this Koala, the people you let in, and the outside services it uses." />
      <div className="flex items-start gap-6 max-[760px]:flex-col max-[760px]:items-stretch">
        <nav aria-label="Settings" className="flex w-48 flex-none flex-col gap-1 max-[760px]:w-full max-[760px]:flex-row max-[760px]:overflow-x-auto">
          {settingsSectionsFor(can).map((one) => (
            <a
              key={one.id}
              href={settingsHash(one.id)}
              aria-current={one.id === section ? 'page' : undefined}
              className={`${link} ${one.id === section ? 'bg-[var(--bark-700)] font-semibold text-slate-100' : 'text-slate-400 hover:bg-[var(--bark-800)] hover:text-slate-200'}`}
            >
              {one.label}
            </a>
          ))}
        </nav>
        <div className="min-w-0 flex-1">
          <Card>
            <div className="space-y-6 p-2">
              {section === 'you' && (
                <>
                  <div>
                    <h2 className="mb-1 text-lg font-bold text-white">Your account</h2>
                    <div className="mt-3 space-y-2 text-sm text-slate-300">
                      <div><strong>Email:</strong> {user.email}</div>
                      <div><strong>Account ID:</strong> <span className="font-mono text-xs">{user.id}</span></div>
                      <div><strong>Created:</strong> {user.createdAt ? new Date(user.createdAt).toLocaleDateString() : '—'}</div>
                    </div>
                  </div>
                  <ChangePassword />
                  <TwoFactorSettings />
                  <SignedInSessions />
                  <OtherSessions />
                  <Security />
                  <DeleteAccount />
                </>
              )}
              {section === 'koala' && (
                <>
                  {can('change-instance-settings') && <InstanceAddresses />}
                  {can('change-instance-settings') && <InstanceUpdates />}
                  <KoalaSection />
                  <ProvisioningCard />
                  <KoalaMachine />
                </>
              )}
              {section === 'people' && (
                <>
                  {can('manage-people') && <KoalaPeople />}
                  {can('manage-people') && <CollaboratorSignIns />}
                  {can('manage-accounts') && <People />}
                  {can('manage-accounts') && <Invites />}
                </>
              )}
              {section === 'connections' && (
                <>
                  <p className="text-sm text-slate-400">Every key and account for an outside service, in one place.</p>
                  <ModelProviders title="Model providers" />
                  <CloudAccounts />
                  {can('administer') && <DriveConnection />}
                </>
              )}
              {section === 'alerts' && (
                <>
                  <Notifications />
                  <InstanceWatch />
                  {can('use') && <AlertsWatched />}
                </>
              )}
              {section === 'files' && (
                <>
                  <OwnFiles />
                  {can('administer') && <GoogleDriveCard />}
                </>
              )}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
