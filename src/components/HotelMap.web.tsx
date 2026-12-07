import { createElement, type CSSProperties } from 'react';
import { StyleSheet, View } from 'react-native';

type HotelMapItem = {
  id: string;
  name: string;
  city: string;
  location: string | null;
  latitude: number | null;
  longitude: number | null;
};

type HotelMapProps = {
  hotels: HotelMapItem[];
  selectedHotelId: string | null;
  region: {
    latitude: number;
    longitude: number;
    latitudeDelta: number;
    longitudeDelta: number;
  };
  onRegionChange: (region: any) => void;
  onSelectHotel: (hotel: HotelMapItem) => void;
};

const iframeStyle: CSSProperties = {
  display: 'block',
  width: '100%',
  height: '100%',
  border: 0,
};

export default function HotelMapWeb({
  hotels,
  selectedHotelId,
  region,
}: HotelMapProps) {
  const selectedLocation =
    hotels.find((hotel) => hotel.id === selectedHotelId && hotel.latitude != null && hotel.longitude != null) ??
    hotels.find((hotel) => hotel.latitude != null && hotel.longitude != null) ??
    null;

  const center = {
    lat: selectedLocation?.latitude ?? region.latitude,
    lng: selectedLocation?.longitude ?? region.longitude,
  };

  const placeQuery = selectedLocation
    ? [selectedLocation.name, selectedLocation.location, selectedLocation.city, 'Sierra Leone']
        .filter((part, index, parts): part is string =>
          Boolean(part?.trim()) &&
          parts.findIndex((candidate) => candidate?.trim().toLowerCase() === part?.trim().toLowerCase()) === index
        )
        .join(', ')
    : `${center.lat},${center.lng}`;
  const mapUrl = new URL('https://maps.google.com/maps');
  mapUrl.searchParams.set('q', placeQuery);
  mapUrl.searchParams.set('z', '15');
  mapUrl.searchParams.set('output', 'embed');

  return (
    <View style={styles.map}>
      {createElement('iframe', {
        title: selectedLocation ? `Google map showing ${selectedLocation.name}` : 'Google map of nearby stays',
        src: mapUrl.toString(),
        loading: 'lazy',
        referrerPolicy: 'no-referrer',
        allowFullScreen: true,
        style: iframeStyle,
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  map: {
    position: 'relative',
    width: '100%',
    height: '100%',
    overflow: 'hidden',
  },
});
