import { StyleSheet, Text, View } from 'react-native';

export type DashboardChartPoint = {
  label: string;
  value: number;
  color?: string;
};

export default function DashboardBarChart({
  title,
  subtitle,
  data,
  color = '#4B5563',
  formatValue = (value) => value.toLocaleString(),
}: {
  title: string;
  subtitle: string;
  data: DashboardChartPoint[];
  color?: string;
  formatValue?: (value: number) => string;
}) {
  const maxValue = Math.max(...data.map((point) => point.value), 0);

  return (
    <View style={styles.panel}>
      <View style={styles.heading}>
        <View>
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.subtitle}>{subtitle}</Text>
        </View>
        <View style={styles.legend}>
          <View style={[styles.legendDot, { backgroundColor: color }]} />
          <Text style={styles.legendText}>TOTAL</Text>
        </View>
      </View>

      {maxValue === 0 ? (
        <View style={styles.empty}>
          <Text style={styles.emptyText}>No activity in this period yet.</Text>
        </View>
      ) : (
        <View style={styles.chart}>
          {data.map((point) => {
            const barHeight = Math.max((point.value / maxValue) * 92, 4);
            return (
              <View key={point.label} style={styles.column}>
                <Text numberOfLines={1} style={styles.value}>{formatValue(point.value)}</Text>
                <View style={styles.track}>
                  <View style={[styles.bar, { height: barHeight, backgroundColor: point.color ?? color }]} />
                </View>
                <Text numberOfLines={1} style={styles.label}>{point.label}</Text>
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    flex: 1,
    minWidth: 0,
    padding: 18,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: '#E9EFF0',
    backgroundColor: '#FFFFFF',
  },
  heading: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 15,
  },
  title: {
    color: '#1F2937',
    fontSize: 14,
    fontWeight: '800',
  },
  subtitle: {
    color: '#94A3B8',
    fontSize: 10,
    marginTop: 4,
  },
  legend: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  legendDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  legendText: {
    color: '#94A3B8',
    fontSize: 8,
    fontWeight: '900',
    letterSpacing: 0.6,
  },
  chart: {
    height: 133,
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 7,
    paddingTop: 3,
    borderBottomWidth: 1,
    borderBottomColor: '#E9EFF0',
  },
  column: {
    flex: 1,
    minWidth: 0,
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  value: {
    width: '100%',
    minHeight: 14,
    color: '#64748B',
    fontSize: 8,
    fontWeight: '700',
    textAlign: 'center',
  },
  track: {
    width: '58%',
    height: 94,
    justifyContent: 'flex-end',
    overflow: 'hidden',
    borderTopLeftRadius: 5,
    borderTopRightRadius: 5,
    backgroundColor: '#F3F4F6',
  },
  bar: {
    width: '100%',
    borderTopLeftRadius: 5,
    borderTopRightRadius: 5,
  },
  label: {
    width: '100%',
    height: 24,
    paddingTop: 6,
    color: '#94A3B8',
    fontSize: 8,
    fontWeight: '700',
    textAlign: 'center',
  },
  empty: {
    height: 133,
    alignItems: 'center',
    justifyContent: 'center',
    borderBottomWidth: 1,
    borderBottomColor: '#E9EFF0',
  },
  emptyText: {
    color: '#94A3B8',
    fontSize: 11,
  },
});
