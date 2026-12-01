// The app's on/off switch: iron when on, like every other "on" state. The
// platform default is green, and green means fat here.
import { Switch as RNSwitch, type SwitchProps } from 'react-native';
import { color } from '../lib/theme';

export function Switch(props: SwitchProps) {
  // activeThumbColor is react-native-web's name for the "on" thumb; native ignores it.
  const web = { activeThumbColor: color.chalk } as object;
  return <RNSwitch trackColor={{ false: color.track, true: color.iron }} thumbColor={props.value ? color.chalk : undefined} ios_backgroundColor={color.track} {...web} {...props} />;
}
