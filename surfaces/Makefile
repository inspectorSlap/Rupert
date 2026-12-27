# Tests: tools/test-all.sh runs every suite; see "Tests" in README.md.
.PHONY: test test-python test-shell test-ctest test-ha test-checks
test:
	tools/test-all.sh
test-python test-shell test-ctest test-ha test-checks:
	tools/test-all.sh $(@:test-%=%)
