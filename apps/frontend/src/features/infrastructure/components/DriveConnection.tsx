import { useQuery } from '@tanstack/react-query'
import { settingsHash } from '../../platform'
import { nothingRead, unreadOf } from '../../../shared/lib/unread'
import ReadFailed from '../../../shared/components/ReadFailed'
import { ButtonLink } from '../../../shared/components/Button'
import { Row, Rows } from '../../../shared/components/Rows'
import { credentialKeys, getDriveStatus } from '../api/credentials'

export function DriveConnection() {
  const drive = useQuery({ queryKey: credentialKeys.one('googledrive'), queryFn: getDriveStatus })
  const unread = unreadOf({ 'Google Drive connection': drive })
  const email = drive.data?.email

  return (
    <div className="space-y-2">
      {unread && <ReadFailed unread={unread} />}
      {!nothingRead(unread) && (
        <Rows label="Google Drive">
          {drive.isPending && <Row title="Google Drive" detail="Backups · checking…" />}
          {drive.data && (
            <Row title="Google Drive" detail={email ? `Backups · connected as ${email}` : 'Backups · not connected'}>
              <ButtonLink small href={settingsHash('files')} label={`${email ? 'Manage' : 'Connect'} Google Drive`}>{email ? 'Manage' : 'Connect'}</ButtonLink>
            </Row>
          )}
        </Rows>
      )}
    </div>
  )
}
