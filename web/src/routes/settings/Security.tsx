import { Devices, QuickConnect } from './Devices.tsx';
import { Passkeys } from './Passkeys.tsx';
import { TwoStep } from './TwoStep.tsx';

/** How the account is signed in to: two-step codes, passkeys, the devices it is open on. */
export function Security() {
  return (
    <>
      <TwoStep />
      <Passkeys />
      <Devices />
      <QuickConnect />
    </>
  );
}
