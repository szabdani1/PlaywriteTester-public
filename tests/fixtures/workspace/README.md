The workspace the end-to-end tests run against: the test shop
(tests/fixtures/shop) in a known state. The harness copies it to `.pwt-e2e/workspace` for each test file, so
changes to your own `workspace/` never affect the tests.
