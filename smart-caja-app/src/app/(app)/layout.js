import AppLayout from '@/components/layout/AppLayout'
import GadgetEmbedWidget from '@/components/GadgetEmbedWidget'

export default function DashboardRootLayout({ children }) {
  return (
    <AppLayout>
      {children}
      <GadgetEmbedWidget />
    </AppLayout>
  )
}
