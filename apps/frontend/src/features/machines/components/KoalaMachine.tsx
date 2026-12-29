import { useInfrastructure } from '../../infrastructure'
import { nothingRead, unreadOf } from '../../../shared/lib/unread'
import ReadFailed from '../../../shared/components/ReadFailed'
import { ButtonLink } from '../../../shared/components/Button'
import { Row, Rows } from '../../../shared/components/Rows'
import { machineHash } from '../lib/machine-address'

export function KoalaMachine() {
  const view = useInfrastructure()
  const unread = unreadOf({ 'clusters and what runs': view })
  const own = view.data?.monitoring.clusters.find((cluster) => cluster.own)

  return (
    <div className="space-y-2">
      {unread && <ReadFailed unread={unread} />}
      {!nothingRead(unread) && (
        <Rows label="Where this Koala runs">
          {view.isPending && <Row title="Where it runs" detail="Reading where this Koala runs…" />}
          {view.data && own && (
            <Row title="Where it runs" detail={own.name}>
              <ButtonLink small href={machineHash(own.id)} label={`Open ${own.name}`}>Open</ButtonLink>
            </Row>
          )}
          {view.data && !own && <Row title="Where it runs" detail="None of the machines Koala can see says it holds this Koala." />}
        </Rows>
      )}
    </div>
  )
}
