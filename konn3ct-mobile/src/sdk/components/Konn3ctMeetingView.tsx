import React from 'react';
import MeetingScreen from '../../screens/MeetingScreen';
import { Konn3ctMeetingProps } from '../types';

/**
 * Konn3ctMeetingView - Standalone reusable React Native UI component for Konn3ct video meetings.
 *
 * Can be embedded directly into React Native screens or wrapped into native iOS/Android
 * container activities/view controllers for native SDK distribution.
 */
export const Konn3ctMeetingView: React.FC<Konn3ctMeetingProps> = (props) => {
  const routeParams = {
    params: {
      roomId: props.roomId,
      meetingToken: props.meetingToken,
      signalUrl: props.signalUrl,
      micOn: props.micOn ?? true,
      cameraOn: props.cameraOn ?? true,
      user: props.user,
    },
  };

  const dummyNavigation: any = {
    goBack: () => props.onLeave?.('user_left'),
    replace: () => props.onLeave?.('user_left'),
    reset: () => props.onLeave?.('user_left'),
    navigate: () => {},
    addListener: () => () => {},
    removeListener: () => {},
    isFocused: () => true,
    setOptions: () => {},
  };

  return (
    <MeetingScreen
      route={routeParams as any}
      navigation={dummyNavigation}
      onSdkLeave={props.onLeave}
      onSdkError={props.onError}
    />
  );
};

export default Konn3ctMeetingView;
