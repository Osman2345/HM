import { Redirect, useLocalSearchParams } from 'expo-router';

export default function PaymentSuccessRedirect() {
  const params = useLocalSearchParams();
  return <Redirect href={{ pathname: '/payment-success', params }} />;
}
