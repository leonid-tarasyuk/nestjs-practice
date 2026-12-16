import { Global, Module } from '@nestjs/common';
import { CognitoTokenVerifier } from './cognito-token-verifier';
import { CognitoService } from './cognito.service';

/** Global: auth, users and the global JwtAuthGuard all talk to the user pool. */
@Global()
@Module({
  providers: [CognitoService, CognitoTokenVerifier],
  exports: [CognitoService, CognitoTokenVerifier],
})
export class CognitoModule {}
