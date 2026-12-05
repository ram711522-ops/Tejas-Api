import { el } from '../../utils/dom.js';
import { iconEl } from '../../utils/icons.js';
import { hrefFor, navigate } from '../../state/router.js';

export function ModuleSubNav({ label = 'Section views', items = [], currentPath = '' }) {
  if (!items || items.length === 0) return null;
  return el(
    'nav',
    { className: 'msn-subNav', 'aria-label': label },
    ...items.map((item) => {
      const active = currentPath === item.to || currentPath.startsWith(`${item.to}/`);
      return el(
        'a',
        {
          href: hrefFor(item.to),
          className: `msn-tab ${active ? 'msn-tabActive' : ''}`,
          'aria-current': active ? 'page' : undefined,
          onClick: (e) => {
            e.preventDefault();
            navigate(item.to);
          },
        },
        item.icon ? iconEl(item.icon, { size: 14 }) : null,
        el('span', null, item.label)
      );
    })
  );
}
