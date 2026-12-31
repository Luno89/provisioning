import { HostKoala, VpsCatalog } from '../../infrastructure'
import { useCan } from '../../platform'
import { PageHeader } from '../../../shared/components/PageHeader'

export function MachineRent({ onBack }: { onBack: () => void }) {
  const operator = useCan()('administer')
  return (
    <div className="mx-auto w-full max-w-[1100px]">
      <PageHeader
        title="Rent a server"
        about="What a server costs at each provider, read from the providers themselves. Filter for what an app needs instead of guessing at a size. One you rent becomes a machine when you add it under Machines, like any other computer."
        back={{ label: 'Machines', onBack }}
      />
      <VpsCatalog />
      {operator && <HostKoala />}
    </div>
  )
}
