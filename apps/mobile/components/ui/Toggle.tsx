import { Pressable, View } from 'react-native';

interface Props {
  value: boolean;
  onChange: (next: boolean) => void;
  /** Read by screen readers. */
  accessibilityLabel?: string;
}

/**
 * On/off switch drawn by the app, so it looks and behaves the same on iOS and
 * Android (the native `Switch` is a Material switch on Android and a Cupertino
 * one on iOS, with different sizes and colour handling).
 */
export function Toggle({ value, onChange, accessibilityLabel }: Props) {
  return (
    <Pressable
      onPress={() => onChange(!value)}
      hitSlop={8}
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      accessibilityLabel={accessibilityLabel}
      className={`w-12 h-7 rounded-full p-0.5 justify-center ${value ? 'bg-primary' : 'bg-border'}`}
    >
      <View className={`w-6 h-6 rounded-full bg-white ${value ? 'self-end' : 'self-start'}`} />
    </Pressable>
  );
}
