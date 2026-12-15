.PHONY: install build test lint typecheck serve clean

install:
	bun install

build:
	bun run build

test:
	bun test

lint:
	bun run lint

typecheck:
	bun run typecheck

serve: build
	bunx serve dist

clean:
	rm -rf dist
