import { useEffect, useRef } from 'react';
import { useCan, useShellStore } from '../features/platform';
import { Button } from '../shared/components/Button';
import { Card } from '../shared/components/Card';
import { PageHeader } from '../shared/components/PageHeader';
import { Row, Rows } from '../shared/components/Rows';
import { menuFor, moreOf, type MenuLink } from './menu';
import ProjectsOn from './ProjectsOn';
import SignedIn from './SignedIn';
import { useMenu } from './useMenu';

export default function More({ onSignOut }: { onSignOut: () => void }) {
  const places = moreOf(menuFor(useCan()('use'))).flatMap((entry): { link: MenuLink; about: { detail?: string } }[] => (entry.under
    ? entry.under.map((link) => ({ link, about: { detail: entry.label } }))
    : [{ link: entry, about: {} }]));
  const { go } = useMenu();
  const closeMore = useShellStore((s) => s.closeMore);
  const list = useRef<HTMLElement>(null);

  useEffect(() => { list.current?.focus(); }, []);

  const open = (link: MenuLink) => {
    closeMore();
    go(link.view, link.path);
  };

  return (
    <section
      id="more"
      ref={list}
      aria-label="More"
      tabIndex={-1}
      onKeyDown={(event) => { if (event.key === 'Escape') closeMore(); }}
      className="min-h-0 flex-1 overflow-y-auto px-3.5 pb-10 pt-4 font-sans outline-none"
    >
      <div className="mx-auto w-full max-w-[760px]">
        <PageHeader title="More" />
        <Card>
          {places.length > 0 && (
            <Rows label="More places">
              {places.map(({ link, about }) => (
                <Row key={link.id} lead={<link.icon size={16} className="flex-none text-slate-400" />} title={link.label} {...about}>
                  <Button small label={`Open ${link.label}`} onClick={() => open(link)}>Open</Button>
                </Row>
              ))}
            </Rows>
          )}
          <ProjectsOn />
          <SignedIn onSignOut={onSignOut} />
        </Card>
      </div>
    </section>
  );
}
