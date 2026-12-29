import sys
import unittest
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'bridge'))
import dashboards

ACCOUNT = 'ABCDEF-ABCDEF-ABCDEF'
BUTTONS = ['ID: ' + ACCOUNT, '$0 eligible GCP credits', 'Google Account: Example (me@example.org)']
BILL = ['Credit balance', '$1,034.56', 'Prepay', '$500.00 added on Dec 26', 'Auto-reload: On']
SPEND = ['Monthly spend cap', 'Experimental', '$41.01', '/', '$100.00',
         'Resets on the first day of each month (PST).']


class BridgeTest(unittest.TestCase):
    def test_refuseless_balance_verifies_account_currency_and_unique_heading(self):
        email = 'me@example.org'
        buttons = ['Account menu, ' + email]
        values = ['Balance', '$88.88', 'Available balance', '$12.34', 'USD',
                  'Top-ups', '$50.00', 'Spent', '$37.66', 'This month', '$7.66', 'Auto-refill']
        self.assertEqual(dashboards.refuseless_balance(values, buttons, email),
                         {'balanceCents': 1234, 'monthCents': 766})
        self.assertEqual(dashboards.refuseless_balance(['Available balance', '$0.00 USD'], buttons, email),
                         {'balanceCents': 0})
        for changed in [values + values, values[:2], values[:4] + ['EUR']]:
            with self.assertRaises(ValueError):
                dashboards.refuseless_balance(changed, buttons, email)
        with self.assertRaises(ValueError):
            dashboards.refuseless_balance(values, buttons, 'other@example.org')
        login = 'https://refuseless.com/login?next=/console/billing'
        self.assertTrue(dashboards.signing_in(login, dashboards.REFUSELESS))
        self.assertFalse(dashboards.signing_in(login, dashboards.STUDIO + 'billing'))
        self.assertFalse(dashboards.matches(dashboards.REFUSELESS + '.fake', dashboards.REFUSELESS))

    def test_pinned_account_and_document(self):
        url = dashboards.STUDIO + 'spend?project=selected'
        self.assertTrue(dashboards.account_matches(BUTTONS, 'me@example.org'))
        self.assertFalse(dashboards.account_matches(BUTTONS, 'someone@example.org'))
        self.assertTrue(dashboards.matches(dashboards.STUDIO + 'u/0/spend?project=selected', url))
        self.assertFalse(dashboards.matches(url + '-other', url))
        self.assertFalse(dashboards.matches('https://example.org/spend?project=selected', url))

    def test_prepaid_not_grant_or_top_up(self):
        self.assertEqual(dashboards.balance(BILL, BUTTONS, ACCOUNT), {'balanceCents': 103456, 'autoReload': True})
        with self.assertRaises(ValueError):
            dashboards.balance(BILL, BUTTONS, 'other')
        for changed in [BILL + BILL, BILL[:2], ['Credit balance', '€20.00', 'Prepay']]:
            with self.assertRaises(ValueError):
                dashboards.balance(changed, BUTTONS, ACCOUNT)

    def test_chromium_spend_label_contains_heading(self):
        class Node(list):
            def __init__(self, role, name='', *children):
                super().__init__(children)
                self.role, self.name, self.childCount = role, name, len(children)

            def getRoleName(self):
                return self.role

        doc = Node('document web', '',
                   Node('label', '', Node('static', SPEND[0])),
                   Node('section', '', Node('static', SPEND[1])),
                   Node('push button', 'Set or edit spend cap'),
                   *(Node('static', text) for text in SPEND[2:]))
        values, buttons = dashboards.fields(doc)
        self.assertEqual(buttons, ['Set or edit spend cap'])
        self.assertEqual(dashboards.monthly(values, datetime.now())['capCents'], 10000)

    def test_monthly_reset_pacific_dst_and_year_boundary(self):
        for month, expected in [(12, '2027-01-01T08:00:00+00:00'), (3, '2026-04-01T07:00:00+00:00')]:
            result = dashboards.monthly(SPEND, datetime(2026, month, 14, tzinfo=dashboards.PACIFIC))
            self.assertEqual(result, {'spentCents': 4101, 'capCents': 10000,
                                      'resetsAt': int(datetime.fromisoformat(expected).timestamp() * 1000)})
        self.assertIsNone(dashboards.monthly(SPEND[:-1], datetime.now())['resetsAt'])
        with self.assertRaises(ValueError):
            dashboards.monthly(SPEND[:4] + ['$0.00'], datetime.now())


if __name__ == '__main__':
    unittest.main()
