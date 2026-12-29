"""Read AI Studio and Refuseless Billing in a dedicated local CUA Linux desktop, never the host browser.

Called by cua sb exec. Only normalized amounts/status leave the guest. The
signed-in profile, accessibility tree and any error details remain here.
"""
import json
import re
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

PROFILE = Path('/home/cua/.config/chromium')
BITWARDEN = Path('/usr/share/chromium/extensions/bitwarden')
REFUSELESS = 'https://refuseless.com/console/billing'
STUDIO = 'https://aistudio.google.com/'
PACIFIC = ZoneInfo('America/Los_Angeles')


def cents(value):
    if not re.fullmatch(r'-?\$(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)\.\d{2}', value):
        raise ValueError('Unknown currency format')
    return int(value.replace('$', '').replace(',', '').replace('.', ''))


def balance(values, buttons, billing):
    if f'ID: {billing}' not in buttons:
        raise ValueError('Wrong billing account')
    if values.count('Credit balance') != 1 or 'Prepay' not in values:
        raise ValueError('Not a prepay balance')
    amount = cents(values[values.index('Credit balance') + 1])
    reloads = {'Auto-reload: On': True, 'Auto-reload: Off': False}
    return {'balanceCents': amount, 'autoReload': next((reloads[v] for v in values if v in reloads), None)}


def monthly(values, now):
    if values.count('Monthly spend cap') != 1:
        raise ValueError('No single monthly cap')
    i = values.index('Monthly spend cap') + 1
    if values[i] == 'Experimental':
        i += 1
    if values[i + 1] != '/':
        raise ValueError('No spend pair')
    used, cap = cents(values[i]), cents(values[i + 2])
    if used < 0 or cap <= 0:
        raise ValueError('Invalid spend pair')
    # Google specifies the first day of each month, Pacific time. Do not
    # assume a fixed UTC offset or a fixed number of days per month.
    reset = None
    if any('Resets on the first day of each month (PST).' in v for v in values):
        first = datetime(now.year + (now.month == 12), now.month % 12 + 1, 1, tzinfo=PACIFIC)
        reset = int(first.timestamp() * 1000)
    return {'spentCents': used, 'capCents': cap, 'resetsAt': reset}


def refuseless_balance(values, buttons, email):
    # The sidebar also has a Balance. Use the USD amount in the Billing section only.
    accounts = [b.casefold() for b in buttons if b.casefold().startswith('account menu, ')]
    if accounts != ['account menu, ' + email.casefold()]:
        raise ValueError('Unverified Refuseless account')
    if values.count('Available balance') != 1:
        raise ValueError('Missing or ambiguous available balance')
    section = values[values.index('Available balance') + 1:]
    if 'Auto-refill' in section:
        section = section[:section.index('Auto-refill')]
    raw = section[0]
    if raw.endswith(' USD'):
        raw = raw[:-4]
    elif section[1:2] != ['USD']:
        raise ValueError('Missing currency')
    result = {'balanceCents': cents(raw)}
    if section.count('This month') == 1:
        try:
            result['monthCents'] = cents(section[section.index('This month') + 1])
        except (ValueError, IndexError):
            pass
    return result


def signing_in(url, expected):
    location = urlsplit(url)
    if location.hostname == 'accounts.google.com':
        return True
    return (expected == REFUSELESS and location.hostname == 'refuseless.com' and
            location.path.rstrip('/') == '/login')


def matches(actual, expected):
    # Chromium sometimes canonicalizes the first login to /u/0/. The account
    # button is checked separately below, not inferred from the slot.
    return actual in (expected, expected.replace(STUDIO, STUDIO + 'u/0/', 1))


def account_matches(buttons, email):
    return any(re.fullmatch(r'Google Account: .*\(' + re.escape(email) + r'\)', b, re.I | re.S)
               for b in buttons)


def frames(desktop):
    try:
        pid = int((PROFILE / 'SingletonLock').readlink().name.rsplit('-', 1)[1])
    except (OSError, IndexError, ValueError):
        return
    for app in desktop:
        if app.name == 'Chromium' and app.get_process_id() == pid:
            for frame in app:
                if frame.name and frame.getRoleName() == 'frame':
                    yield (pid, frame.path), frame


def document(frame):
    import pyatspi
    doc = pyatspi.findDescendant(frame, lambda n: n.getRoleName() == 'document web')
    if doc is None:
        return None, ''
    return doc, doc.queryDocument().getAttributeValue('URI') or ''


def fields(doc):
    # Descend into the embedded Payments document. Do not read form values,
    # login pages, unrelated windows or the clipboard.
    values, buttons = [], []
    stack = [doc]
    for _ in range(2500):
        if not stack:
            return values, buttons
        node = stack.pop()
        role = node.getRoleName()
        if role in ('password text', 'entry'):
            continue
        if role in ('push button', 'toggle button', 'link', 'menu button', 'push button menu'):
            buttons.append(node.name.strip())
        # Chromium wraps the Spend heading in a label with a static text child.
        # Traverse container labels, counting the heading exactly once.
        if role in ('static', 'text') or (role == 'label' and not node.childCount):
            value = node.name.strip()
            if value:
                values.append(value)
            continue
        stack.extend(reversed(list(node)))
    raise ValueError('Unexpected page size')


def close_reader(frame, url):
    import pyatspi
    _, current = document(frame)
    if not matches(current, url):
        return
    # Only the native tab strip of our new single-tab window. Never send
    # keys to a focused window or invoke a button in web content.
    tabs = pyatspi.findAllDescendants(frame, lambda n: n.getRoleName() == 'page tab')
    if len(tabs) != 1:
        return
    close = pyatspi.findDescendant(tabs[0], lambda n: n.name == 'Close' and n.getRoleName() == 'push button')
    if close is not None:
        close.queryAction().doAction(0)
        time.sleep(.5)


class SignIn(Exception):
    pass


def read_page(desktop, url, email, parse):
    before = dict(frames(desktop))
    for frame in before.values():
        if signing_in(document(frame)[1], url):
            raise SignIn()  # Leave interactive sign-in alone, including on retry.
    subprocess.Popen(['/usr/bin/chromium', '--force-renderer-accessibility', '--lang=en-US',
                      '--password-store=gnome-libsecret', '--load-extension=' + str(BITWARDEN),
                      '--user-data-dir=' + str(PROFILE), '--no-first-run', '--no-default-browser-check',
                      '--new-window', url], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                     stderr=subprocess.DEVNULL, start_new_session=True)
    owned = None
    try:
        end = time.monotonic() + 12
        while time.monotonic() < end:
            time.sleep(.45)
            for key, frame in frames(desktop):
                if key in before:
                    continue
                doc, current = document(frame)
                if signing_in(current, url):
                    raise SignIn()
                if doc is None or not matches(current, url):
                    continue
                owned = frame
                values, buttons = fields(doc)
                if url != REFUSELESS and not account_matches(buttons, email):
                    continue
                try:
                    result = parse(values, buttons)
                except (ValueError, IndexError):
                    continue  # embedded payment frames may still be loading
                if document(frame)[1] == current:
                    return result
        raise TimeoutError('Unverified dashboard')
    finally:
        if owned is not None:
            close_reader(owned, url)


def sample(cfg):
    import pyatspi
    if not (BITWARDEN / 'manifest.json').is_file() or Path('/etc/hostname').read_text().strip() != 'personal-provider-usage':
        raise ValueError('Not the configured Palm desktop')
    desktop = pyatspi.Registry.getDesktop(0)
    if any(app.name == 'gcr-prompter' and app.childCount for app in desktop):
        return {'status': 'keyring'}  # never interact with secret fields
    if cfg.get('site') == 'refuseless':
        email = cfg['email']
        return read_page(desktop, REFUSELESS, email,
                         lambda values, buttons: refuseless_balance(values, buttons, email))
    email, billing, project = (cfg[k] for k in ('email', 'billing', 'project'))
    if not (re.fullmatch(r'[0-9A-F]{6}(-[0-9A-F]{6}){2}', billing) and
            re.fullmatch(r'[a-z][a-z0-9-]{4,28}[a-z0-9]', project)):
        raise ValueError('Invalid binding')
    result = read_page(desktop, STUDIO + 'billing?billing=' + billing, email,
                       lambda values, buttons: balance(values, buttons, billing))
    result['monthly'] = None
    try:
        result['monthly'] = read_page(desktop, STUDIO + 'spend?project=' + project, email,
                                     lambda values, _: monthly(values, datetime.now(PACIFIC)))
    except (TimeoutError, SignIn):
        pass
    return result


if __name__ == '__main__':
    try:
        print(json.dumps(sample(json.load(sys.stdin))))
    except SignIn:
        print(json.dumps({'status': 'sign_in'}))
    except Exception:
        sys.exit(1)
