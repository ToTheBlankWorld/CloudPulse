# CloudPulse

**CloudPulse** is a cloud and service monitoring dashboard built with the MERN stack. It registers HTTP/HTTPS endpoints, checks them on a real background schedule, stores every result in MongoDB, opens and resolves incidents automatically, and presents live availability and response-time analytics in a professional operations console.

> Full documentation (screenshots, API reference, architecture, testing, deployment and Code0 assessment records) is completed in Stage 11.

## Status

Under active staged development. See [`docs/development/EXECUTION_STATUS.md`](docs/development/EXECUTION_STATUS.md).

## Quick start

```bash
# 1. Configure environment
cp .env.example .env   # then fill in real values

# 2. Install dependencies
npm install

# 3. Run backend + frontend in development
npm run dev
```

## Documentation

- [Initial architecture](docs/architecture/initial-architecture.md)
- [Execution status](docs/development/EXECUTION_STATUS.md)
