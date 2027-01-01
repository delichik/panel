import { Link } from 'react-router-dom';
import { useI18n } from '@/i18n';
import { useSessionStore } from '@/stores/session';
import { visibleNavGroups } from './navModel';

export interface NavListProps {
  id?: string;
  activeKey?: string;
  collapsed?: boolean;
  label: string;
  onNavigate?: () => void;
}

/**
 * Permission-filtered navigation. Active items keep both the brand colour and
 * `aria-current="page"` so deep links stay addressable; collapsed rails keep
 * a readable name on every icon through aria-label + native title.
 */
export default function NavList({ id, activeKey, collapsed = false, label, onNavigate }: NavListProps) {
  const { t } = useI18n();
  const can = useSessionStore((state) => state.can);
  const groups = visibleNavGroups(can);

  return (
    <nav id={id} className={`nav${collapsed ? ' nav--collapsed' : ''}`} aria-label={label}>
      {groups.map((group) => {
        // A group whose only item repeats its title (the home group: "Overview")
        // would print the same caption twice; the link already names it.
        const headingRepeatsItem =
          group.items.length === 1 && group.items[0]?.titleKey === group.titleKey;
        return (
          <div className="nav__group" key={group.key}>
            {headingRepeatsItem ? null : (
              <div className="nav__group-title">
                {collapsed ? (
                  <>
                    <span className="nav__group-rule" aria-hidden="true" />
                    <span className="sr-only">{t(group.titleKey)}</span>
                  </>
                ) : (
                  t(group.titleKey)
                )}
              </div>
            )}
            <ul className="nav__list">
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = activeKey === item.key;
                return (
                  <li key={item.key}>
                    <Link
                      to={item.to}
                      className={`nav__item${active ? ' nav__item--active' : ''}`}
                      aria-current={active ? 'page' : undefined}
                      aria-label={collapsed ? t(item.titleKey) : undefined}
                      title={t(item.titleKey)}
                      onClick={onNavigate}
                    >
                      <Icon className="nav__icon" size={16} strokeWidth={1.8} aria-hidden="true" />
                      {collapsed ? null : <span className="nav__label">{t(item.titleKey)}</span>}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}
