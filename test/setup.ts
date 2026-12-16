import { Logger } from '@nestjs/common';

// Keep unit test output clean: services log business events through Nest's Logger.
Logger.overrideLogger(false);
